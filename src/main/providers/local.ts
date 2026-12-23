import type { Preset } from './presets';

/** Claude Code tidies up its conversation at 120,000 tokens, so a model needs a little more room than that. */
const WANTED = 131_072;
const LEAST = 100_000;
const AGAIN = 10 * 60_000;

/**
 * Programs on the owner's computer load models with little room unless asked, often 4,000 tokens.
 * The instructions alone are longer, and what does not fit is cut off without a word. So Hydrogen asks for more.
 */
export class LocalModels {
  private readonly known = new Map<string, { name: string; at: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  /** The name to use for this model, with enough room. Other providers' models are returned as they are. */
  async prepare(p: Preset, model: string): Promise<string> {
    if (p.id !== 'ollama' && p.id !== 'lmstudio') return model;
    const key = `${p.openai} ${model}`;
    const old = this.known.get(key);
    if (old && this.now() - old.at < AGAIN) return old.name;
    const base = p.openai.replace(/\/v1$/, '');
    const name = p.id === 'ollama' ? await ollama(base, model) : await lmStudio(base, model);
    this.known.set(key, { name, at: this.now() });
    return name;
  }
}

async function call(url: string, body?: object): Promise<any> {
  const r = await fetch(url, { ...(body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(10 * 60_000) });
  if (!r.ok) throw new Error(`The model could not be loaded with enough room: ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

function room(most: number | undefined): number {
  if (most !== undefined && most < LEAST) throw new Error(`This model can only keep ${most.toLocaleString('en-US')} tokens in mind. The work needs ${LEAST.toLocaleString('en-US')}.`);
  return Math.min(WANTED, most ?? WANTED);
}

/** A second name for the same files, with the larger room written into it. It takes no extra space on the disk. */
async function ollama(base: string, model: string): Promise<string> {
  if (/[:-]cloud$/.test(model)) return model;
  const info = (await call(`${base}/api/show`, { model })).model_info ?? {};
  const most = Object.entries(info).find(([k]) => k.endsWith('.context_length'))?.[1];
  const name = `hydrogen-${model.toLowerCase().replace(/[^a-z0-9.]+/g, '-')}`;
  await call(`${base}/api/create`, { model: name, from: model, parameters: { num_ctx: room(typeof most === 'number' ? most : undefined) }, stream: false });
  return name;
}

async function lmStudio(base: string, model: string): Promise<string> {
  const m = ((await call(`${base}/api/v1/models`)).models as any[] | undefined)?.find((x) => x.key === model || x.loaded_instances?.some((i: any) => i.id === model));
  if (!m) return model;
  const wanted = room(m.max_context_length ?? undefined);
  const loaded = m.loaded_instances?.find((i: any) => i.config?.context_length >= wanted);
  return loaded ? loaded.id : (await call(`${base}/api/v1/models/load`, { model: m.key, context_length: wanted })).instance_id ?? model;
}
