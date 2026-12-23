/**
 * Claude Code speaks Anthropic's Messages form. Most other AIs speak OpenAI's chat completions.
 * This file turns one into the other, both ways. It has no state and does no network calls.
 */

type Json = Record<string, any>;

export interface TranslateOptions {
  newLimit?: boolean; effort?: boolean;
  /** Extra data a provider attached to a tool call and wants back, by call id. */
  extra?: (id: string) => unknown;
}

const plain = (content: unknown): string => typeof content === 'string' ? content
  : Array.isArray(content) ? content.map((c: Json) => (c.type === 'text' ? c.text : '')).filter(Boolean).join('\n') : '';

function pictures(content: unknown): Json[] {
  return Array.isArray(content) ? content.filter((c: Json) => c.type === 'image').map((c: Json) => ({
    type: 'image_url', image_url: { url: c.source?.type === 'url' ? c.source.url : `data:${c.source?.media_type};base64,${c.source?.data}` },
  })) : [];
}

export function toOpenAi(body: Json, o: TranslateOptions = {}): Json {
  const messages: Json[] = [];
  const system = plain(body.system);
  if (system) messages.push({ role: 'system', content: system });
  for (const m of body.messages as Json[]) {
    const parts: Json[] = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content ?? [];
    if (m.role === 'assistant') {
      const calls = parts.filter((p) => p.type === 'tool_use').map((p) => ({
        id: p.id, type: 'function', function: { name: p.name, arguments: JSON.stringify(p.input ?? {}) },
        ...(o.extra?.(p.id) ? { extra_content: o.extra(p.id) } : {}),
      }));
      const text = plain(parts);
      if (text || calls.length) messages.push({ role: 'assistant', content: text || null, ...(calls.length ? { tool_calls: calls } : {}) });
      continue;
    }
    if (m.role === 'system') { messages.push({ role: 'system', content: plain(m.content) }); continue; }
    // Answers to tool calls have to follow the call directly. Pictures are only allowed in a user message, so they come after.
    const seen: Json[] = [];
    for (const p of parts) if (p.type === 'tool_result') {
      const shown = pictures(p.content);
      messages.push({ role: 'tool', tool_call_id: p.tool_use_id, content: `${p.is_error ? 'Error: ' : ''}${plain(p.content)}` || (shown.length ? 'The pictures follow.' : 'Done.') });
      seen.push(...shown);
    }
    const rest = [...seen, ...pictures(parts), ...parts.filter((p) => p.type === 'text' && p.text).map((p) => ({ type: 'text', text: p.text }))];
    if (rest.length) messages.push({ role: 'user', content: rest.every((r) => r.type === 'text') ? rest.map((r) => r.text).join('\n\n') : rest });
  }
  const choice = body.tool_choice as Json | undefined;
  const effort = body.output_config?.effort as string | undefined;
  return {
    model: body.model, messages, stream: Boolean(body.stream),
    ...(body.stream ? { stream_options: { include_usage: true } } : {}),
    ...(body.max_tokens ? { [o.newLimit ? 'max_completion_tokens' : 'max_tokens']: body.max_tokens } : {}),
    ...(o.effort && effort ? { reasoning_effort: effort === 'max' || effort === 'xhigh' ? 'high' : effort } : {}),
    ...(body.tools?.length ? {
      tools: (body.tools as Json[]).filter((t) => t.input_schema).map((t) => {
        const { $schema: _drop, ...parameters } = t.input_schema;
        return { type: 'function', function: { name: t.name, description: t.description ?? '', parameters } };
      }),
      ...(choice ? { tool_choice: choice.type === 'any' ? 'required' : choice.type === 'tool' ? { type: 'function', function: { name: choice.name } } : choice.type } : {}),
    } : {}),
  };
}

/**
 * Makes a request in OpenAI's form fit an AI without eyes or with little room. Old answers of tools are left out first,
 * oldest first. Instructions and the latest steps are never touched. null means that this was not enough.
 */
export function fit(sent: Json, room: { blind?: boolean; most?: number }): Json | null {
  if (!room.blind && !room.most) return sent;
  const messages = (sent.messages ?? []).map((m: Json) => (room.blind && Array.isArray(m.content)
    ? { ...m, content: m.content.map((c: Json) => (c.type === 'image_url' ? '(A picture. You cannot see pictures.)' : c.text ?? '')).join('\n\n') } : m)) as Json[];
  const out = { ...sent, messages };
  let size = Buffer.byteLength(JSON.stringify(out));
  const most = room.most ?? Infinity;
  for (let i = 0; i < messages.length - 6 && size > most; i++) {
    const m = messages[i];
    if (m.role !== 'tool' || typeof m.content !== 'string' || m.content.length < 400) continue;
    messages[i] = { ...m, content: '(Left out to save room. Do it again if you still need the answer.)' };
    size -= Buffer.byteLength(JSON.stringify(m)) - Buffer.byteLength(JSON.stringify(messages[i]));
  }
  return size > most ? null : out;
}

const STOP: Record<string, string> = { stop: 'end_turn', length: 'max_tokens', tool_calls: 'tool_use', function_call: 'tool_use', content_filter: 'refusal' };
const input = (args: string): unknown => { try { return args ? JSON.parse(args) : {}; } catch { return {}; } };
const used = (u: Json | undefined) => ({
  input_tokens: Math.max(0, (u?.prompt_tokens ?? 0) - (u?.prompt_tokens_details?.cached_tokens ?? 0)), output_tokens: u?.completion_tokens ?? 0,
  cache_read_input_tokens: u?.prompt_tokens_details?.cached_tokens ?? 0, cache_creation_input_tokens: 0,
});

/** A whole answer, for requests that do not stream. */
export function fromOpenAi(r: Json, model: string, keep?: (id: string, extra: unknown) => void): Json {
  const c = r.choices?.[0] ?? {};
  const calls = (c.message?.tool_calls ?? []) as Json[];
  for (const t of calls) if (t.extra_content) keep?.(t.id, t.extra_content);
  return {
    id: r.id ?? 'msg', type: 'message', role: 'assistant', model,
    content: [...(c.message?.content ? [{ type: 'text', text: c.message.content }] : []), ...calls.map((t) => ({ type: 'tool_use', id: t.id, name: t.function?.name, input: input(t.function?.arguments ?? '') }))],
    stop_reason: calls.length ? 'tool_use' : STOP[c.finish_reason] ?? 'end_turn', stop_sequence: null, usage: used(r.usage),
  };
}

/** Turns OpenAI's stream into Anthropic's, chunk by chunk. */
export class StreamTranslator {
  private index = -1;
  private open = false;
  private readonly calls = new Map<number, { id: string; name: string; args: string }>();
  private stop = 'end_turn';
  private usage: Json | undefined;
  private started = false;
  ended = false;

  constructor(private readonly model: string, private readonly keep?: (id: string, extra: unknown) => void) {}

  private event(type: string, data: Json) { return `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`; }

  private begin(): string {
    if (this.started) return '';
    this.started = true;
    return this.event('message_start', { message: { id: `msg_${Date.now()}`, type: 'message', role: 'assistant', model: this.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } } });
  }

  private close(): string {
    if (!this.open) return '';
    this.open = false;
    return this.event('content_block_stop', { index: this.index });
  }

  chunk(c: Json): string {
    let out = this.begin();
    if (c.usage) this.usage = c.usage;
    const choice = c.choices?.[0];
    if (!choice) return out;
    const d = choice.delta ?? {};
    if (d.content) {
      if (!this.open) { this.open = true; out += this.event('content_block_start', { index: ++this.index, content_block: { type: 'text', text: '' } }); }
      out += this.event('content_block_delta', { index: this.index, delta: { type: 'text_delta', text: d.content } });
    }
    for (const t of (d.tool_calls ?? []) as Json[]) {
      // Some providers mix the pieces of several calls, so each call is sent on once it is whole.
      const n = t.index ?? (t.id ? this.calls.size : this.calls.size - 1);
      const call = this.calls.get(n) ?? { id: t.id || `call_${Date.now()}_${n}`, name: '', args: '' };
      this.calls.set(n, call);
      if (t.function?.name) call.name = t.function.name;
      call.args += t.function?.arguments ?? '';
      if (t.extra_content) this.keep?.(call.id, t.extra_content);
      out += this.event('ping', {});
    }
    if (choice.finish_reason && !this.calls.size) this.stop = STOP[choice.finish_reason] ?? 'end_turn';
    return out;
  }

  end(): string {
    if (this.ended) return '';
    this.ended = true;
    let out = this.begin();
    if (this.index < 0 && !this.calls.size) { // An empty answer still needs one block.
      this.open = true;
      out += this.event('content_block_start', { index: ++this.index, content_block: { type: 'text', text: '' } });
    }
    out += this.close();
    for (const c of this.calls.values()) {
      this.stop = 'tool_use';
      out += this.event('content_block_start', { index: ++this.index, content_block: { type: 'tool_use', id: c.id, name: c.name, input: {} } });
      out += this.event('content_block_delta', { index: this.index, delta: { type: 'input_json_delta', partial_json: c.args || '{}' } });
      out += this.event('content_block_stop', { index: this.index });
    }
    return `${out}${this.event('message_delta', { delta: { stop_reason: this.stop, stop_sequence: null }, usage: used(this.usage) })}${this.event('message_stop', {})}`;
  }
}

/** A provider's error in Anthropic's form, which Claude Code knows how to retry or report. */
export function errorBody(status: number, text: string): Json {
  let message = text.slice(0, 500);
  try { const j = JSON.parse(text); const e = Array.isArray(j) ? j[0]?.error : j.error; message = String(e?.message ?? e ?? j.message ?? message); } catch { /* Plain text. */ }
  const type = status === 401 || status === 403 ? 'authentication_error' : status === 429 ? 'rate_limit_error' : status === 404 ? 'not_found_error' : status >= 500 ? 'api_error' : 'invalid_request_error';
  return { type: 'error', error: { type, message } };
}
