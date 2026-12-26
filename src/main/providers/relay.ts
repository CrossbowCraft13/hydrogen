import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ProviderId } from '../../shared/types';
import { LocalModels } from './local';
import type { Preset } from './presets';
import { errorBody, fit, fromOpenAi, StreamTranslator, toOpenAi } from './translate';

/** Why a model did not answer. `whole` means that nothing of this AI could be reached. */
export interface Trouble { model: string; whole: boolean; why: string; at: number }

export interface Upstream { preset: Preset; key: string | null }

const HOUR = 3_600_000;
/** Claude Code and Hermes know these words, and sum up the conversation when they read them. */
const TOO_LONG = 'prompt is too long: maximum context length exceeded';

/** When a provider that said "too many requests" can be asked again. */
export function resetOf(headers: Headers, now: number): number | null {
  const reset = Number(headers.get('x-ratelimit-reset'));
  if (reset > 0) { // Written as a moment in seconds or milliseconds, or as seconds from now.
    const at = reset > 1e12 ? reset : reset > 1e9 ? reset * 1000 : now + reset * 1000;
    if (at > now && at < now + 8 * 24 * HOUR) return at;
  }
  const after = Number(headers.get('retry-after'));
  return after > 0 ? now + after * 1000 : null;
}

/**
 * A door on this computer only, between the agents and the AI the owner chose. Claude Code and Hermes get an address
 * and a password that is new every time Hydrogen starts. The real key is added here, so no other program ever has it.
 * The owner's Claude plan never passes through here: Claude Code talks to Anthropic itself.
 */
export class Relay {
  readonly token = randomBytes(24).toString('base64url');
  private server: Server | null = null;
  private port = 0;
  /** Data that a provider attached to its tool calls and wants to see again. */
  private readonly extras = new Map<string, unknown>();
  private readonly limits = new Map<ProviderId, number>();
  /** Models whose last answer was a failure of the provider, by provider and model. */
  private readonly troubles = new Map<string, Trouble>();
  private readonly local: LocalModels;

  constructor(private readonly upstream: (id: ProviderId) => Promise<Upstream | null>, private readonly now: () => number = Date.now) { this.local = new LocalModels(now); }

  async start(): Promise<void> {
    if (this.server) return;
    const server = this.server = createServer((req, res) => { void this.handle(req, res).catch((e) => this.fail(res, 502, (e as Error).message)); });
    server.requestTimeout = 0;
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    this.port = (server.address() as AddressInfo).port;
    server.unref();
  }

  stop() { this.server?.close(); this.server?.closeAllConnections(); this.server = null; }

  /** The address for Claude Code (`claude`) or for programs that speak OpenAI's form (`openai`). */
  address(kind: 'claude' | 'openai', id: ProviderId) { return `http://127.0.0.1:${this.port}/${kind}/${id}${kind === 'openai' ? '/v1' : ''}`; }

  /** When the provider said its limit ends, if it said so lately. */
  limitedUntil(id: ProviderId): number | null { const t = this.limits.get(id); return t && t > this.now() ? t : null; }

  /** What is wrong with one of these models, when the last thing heard of it was a failure a short while ago. */
  trouble(id: ProviderId, models: string[]): Trouble | null {
    for (const m of models) { const t = this.troubles.get(`${id} ${m}`); if (t && this.now() - t.at < HOUR / 4) return t; }
    return null;
  }
  forgetTrouble(id: ProviderId, model: string) { this.troubles.delete(`${id} ${model}`); }

  private fail(res: ServerResponse, status: number, message: string) {
    if (res.headersSent) { res.end(); return; }
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(errorBody(status, message)));
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const given = String(req.headers['x-api-key'] ?? '') || String(req.headers.authorization ?? '').replace(/^Bearer /i, '');
    // A web page can send requests to this address too, but never with the password.
    if (given !== this.token) return this.fail(res, 401, 'Not allowed.');
    const m = /^\/(claude|openai)\/([\w-]+)(\/v1\/[\w/.-]*)/.exec(req.url ?? '');
    if (!m) return this.fail(res, 404, 'There is no such AI.');
    const [, kind, id, path] = m;
    const parts: Buffer[] = [];
    for await (const c of req) parts.push(c as Buffer);
    let raw = Buffer.concat(parts);
    const gone = new AbortController();
    res.on('close', () => gone.abort());

    // Only real questions say how a model is doing.
    const model = req.method === 'POST' && /\/(messages|chat\/completions)$/.test(path) ? String(JSON.parse(raw.toString() || '{}').model ?? '') : '';
    const trouble = (why: string, whole = false) => { if (model && !gone.signal.aborted) this.troubles.set(`${id} ${model}`, { model, whole, why: why.replace(/\s+/g, ' ').slice(0, 200), at: this.now() }); };
    const up = await this.upstream(id).catch((e) => { trouble((e as Error).message, true); throw e; });
    if (!up) return this.fail(res, 404, 'There is no such AI.');
    const { preset, key } = up;
    if (preset.kind === 'local' && raw.length && !path.endsWith('/count_tokens')) {
      const body = JSON.parse(raw.toString());
      try { raw = Buffer.from(JSON.stringify({ ...body, model: await this.local.prepare(preset, String(body.model)) })); } catch (e) { if (e instanceof TypeError) trouble('it is not running', true); return this.fail(res, 400, e instanceof TypeError ? `${preset.name} is not running.` : (e as Error).message); }
    }
    const auth: Record<string, string> = key ? { authorization: `Bearer ${key}`, ...(preset.id === 'anthropic' && kind === 'claude' ? { 'x-api-key': key } : {}) } : {};
    if (preset.id === 'anthropic' && kind === 'claude') delete auth.authorization;
    const ask = async (url: string, body: string | null, more: Record<string, string> = {}) => {
      const r = await fetch(url, { method: body === null ? 'GET' : 'POST', headers: { 'content-type': 'application/json', ...auth, ...more }, body, signal: gone.signal }).catch((e) => {
        if (gone.signal.aborted) throw e;
        trouble(preset.kind === 'local' ? 'it is not running' : 'it could not be reached', true);
        throw new Error(preset.kind === 'local' ? `${preset.name} is not running.` : `${preset.name} could not be reached.`);
      });
      if (r.status === 429 || r.status === 402) this.limits.set(id, resetOf(r.headers, this.now()) ?? this.now() + (r.status === 402 ? 6 * HOUR : preset.pause ?? HOUR));
      else if (r.ok) { this.limits.delete(id); if (model) this.forgetTrouble(id, model); }
      else if (r.status >= 500 || r.status === 403 || r.status === 404) trouble(`error ${r.status}`);
      return r;
    };
    const pass = async (r: Response) => {
      const headers: Record<string, string> = {};
      for (const h of ['content-type', 'retry-after', 'x-should-retry']) if (r.headers.get(h)) headers[h] = r.headers.get(h)!;
      res.writeHead(r.status, headers);
      if (r.body) for await (const c of r.body) if (!res.write(c)) await new Promise((next) => { res.once('drain', next); res.once('close', next); });
      res.end();
    };

    if (kind === 'openai') {
      if (raw.length && (preset.blind || preset.most)) {
        const small = fit(JSON.parse(raw.toString()), preset);
        if (!small) return this.fail(res, 400, TOO_LONG);
        raw = Buffer.from(JSON.stringify(small));
      }
      return pass(await ask(preset.openai + path.slice(3), req.method === 'GET' ? null : raw.toString()));
    }
    if (preset.anthropic) {
      const more: Record<string, string> = { 'anthropic-version': String(req.headers['anthropic-version'] ?? '2023-06-01') };
      if (req.headers['anthropic-beta']) more['anthropic-beta'] = String(req.headers['anthropic-beta']);
      return pass(await ask(preset.anthropic + path, req.method === 'GET' ? null : raw.toString(), more));
    }

    const body = JSON.parse(raw.toString() || '{}');
    if (path.endsWith('/count_tokens')) {
      // Pictures would count as text here, so they are left out. An estimate is enough: it only decides when to tidy up a long conversation.
      const text = JSON.stringify(body, (k, v) => (k === 'data' && typeof v === 'string' && v.length > 1000 ? '' : v));
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ input_tokens: Math.ceil(text.length / 3.6) }));
      return;
    }
    if (path !== '/v1/messages') return this.fail(res, 404, 'Not supported.');
    const google = /generativelanguage/.test(preset.openai);
    const sent = fit(toOpenAi(body, {
      newLimit: preset.newLimit, effort: preset.effort,
      // Gemini refuses its own earlier calls without their signature. After a restart the documented stand-in is used.
      extra: (call) => this.extras.get(call) ?? (google ? { google: { thought_signature: 'skip_thought_signature_validator' } } : undefined),
    }), preset);
    if (!sent) return this.fail(res, 400, TOO_LONG);
    let r = await ask(`${preset.openai}/chat/completions`, JSON.stringify(sent));
    if (r.status === 400 && sent.reasoning_effort) { // Not every model has the setting.
      const why = await r.text();
      if (/reasoning|effort|thinking/i.test(why)) { delete sent.reasoning_effort; r = await ask(`${preset.openai}/chat/completions`, JSON.stringify(sent)); } else return this.fail(res, 400, why);
    }
    if (!r.ok) {
      const after = r.headers.get('retry-after');
      res.writeHead(r.status, { 'content-type': 'application/json', ...(after ? { 'retry-after': after } : {}) }).end(JSON.stringify(errorBody(r.status, await r.text())));
      return;
    }
    const keep = (call: string, extra: unknown) => { this.extras.set(call, extra); if (this.extras.size > 5000) this.extras.delete(this.extras.keys().next().value!); };
    if (!body.stream) { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(fromOpenAi(await r.json() as object, body.model, keep))); return; }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    const t = new StreamTranslator(body.model, keep);
    const text = new TextDecoder();
    let rest = '';
    const read = (line: string) => {
      const data = /^data:\s*(.+)$/.exec(line)?.[1];
      if (!data || data === '[DONE]') return;
      let c: any;
      try { c = JSON.parse(data); } catch { return; }
      if (c.error) { trouble(String(c.error.message ?? 'an error in the middle of an answer')); res.write(`event: error\ndata: ${JSON.stringify(errorBody(Number(c.error.code) || 500, JSON.stringify(c)))}\n\n`); t.ended = true; return; }
      if (!t.ended) res.write(t.chunk(c));
    };
    for await (const c of r.body!) {
      const lines = (rest + text.decode(c, { stream: true })).split(/\r?\n/);
      rest = lines.pop() ?? '';
      lines.forEach(read);
    }
    read(rest);
    res.end(t.end());
  }
}
