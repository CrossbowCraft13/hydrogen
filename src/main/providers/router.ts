import type { Effort, ProviderId, ProviderView, Settings, Task } from '../../shared/types';
import { DownError, KeyError, LimitError, SignedOutError } from '../agents/errors';
import { preset, PRESETS, rank, type ListedModel, type Preset } from './presets';
import { Relay } from './relay';

/** Who answers one piece of work, and how to reach them. */
export interface Route {
  id: ProviderId;
  name: string;
  /** What Claude Code needs to know. Empty for the owner's own Claude plan. */
  env: Record<string, string>;
  /** The model for the task it was picked for, and the one for quick questions on the way. */
  model: string; quick: string;
  effort: Effort;
  sees: boolean;
  /** How Hermes reaches it. null means through its Claude connection. */
  openai: { url: string; key: string } | null;
}

export const CLAUDE_ROUTE: Route = { id: 'claude', name: 'Claude', env: {}, model: 'opus', quick: 'sonnet', effort: 'auto', sees: true, openai: null };

/** Kept in the app's database. The key itself is encrypted separately. */
interface Saved { url?: string; models?: ListedModel[]; auto?: string; /** Models that Hydrogen found for single tasks. */ tasks?: Partial<Record<Task, string>>; sees?: Record<string, boolean> }

export interface RouterDeps {
  settings: () => Settings;
  get: <T>(key: string) => T | null;
  set: (key: string, value: unknown) => void;
  secret: (key: string) => string | null;
  setSecret: (key: string, value: string | null) => void;
  claudeReady: () => boolean;
  changed: () => void;
  /** Starts DeepAI Gateway if it is not running, and gives its address. */
  gateway?: () => Promise<string>;
  now?: () => number;
}

/** How long an AI is left alone after it did not answer. */
const REST = 15 * 60_000;
const ALL_TASKS: Task[] = ['lead', 'build', 'words', 'quick', 'look'];

/** A small blue square, to find out if a model can see. */
const BLUE = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAUElEQVR42u3PQQkAAAgEsAthHPtHMYcRfAuDFViq57UICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICFwWdGZhHgPapSIAAAAASUVORK5CYII=';

export class Router {
  readonly relay: Relay;
  private readonly now: () => number;

  constructor(private readonly d: RouterDeps) {
    this.now = d.now ?? Date.now;
    this.relay = new Relay(async (id) => { const p = await this.reach(id); return p && { preset: p, key: this.key(p) }; }, this.now);
  }

  private saved(id: ProviderId): Saved { return this.d.get<Saved>(`ai:${id}`) ?? {}; }
  private save(id: ProviderId, patch: Saved) { this.d.set(`ai:${id}`, { ...this.saved(id), ...patch }); }
  private key(p: Preset) { return this.d.secret(`aiKey:${p.keyOf ?? p.id}`); }

  /** The preset with the owner's own address in it, where there is one. */
  private place(id: ProviderId): Preset | null {
    const p = preset(id);
    const url = p && this.saved(id).url;
    if (!p || !url) return p;
    const base = url.replace(/\/+$/, '').replace(/\/v1$/, '');
    return { ...p, openai: `${base}/v1`, ...(p.anthropic ? { anthropic: base } : {}) };
  }

  /** The same, for right before a request. DeepAI's program is started first, and its address can be a new one each time. */
  private async reach(id: ProviderId): Promise<Preset | null> {
    if (id === 'deepai' && this.d.gateway) { const url = await this.d.gateway(); if (this.saved(id).url !== url) this.save(id, { url }); }
    return this.place(id);
  }

  ready(id: ProviderId): boolean {
    if (id === 'claude') return this.d.claudeReady();
    const p = this.place(id);
    return Boolean(p?.openai && (p.kind === 'local' || p.kind === 'custom' || this.key(p)) && this.model(id));
  }

  /** The owner's pick, or the one that passed Hydrogen's check. */
  private model(id: ProviderId): string | null { return this.d.settings().models[id] ?? this.saved(id).auto ?? null; }

  /** Every model that can do this task, best first. An owner who picked one model gets that one for everything that has no pick of its own. */
  private modelsFor(id: ProviderId, task: Task): string[] {
    const { models, taskModels } = this.d.settings();
    const [mine, found] = [taskModels[id] ?? {}, models[id] ? {} : this.saved(id).tasks ?? {}];
    return [...new Set([mine[task], found[task], this.model(id), ...Object.values(mine), ...Object.values(found)].filter((m): m is string => Boolean(m)))];
  }
  private modelFor(id: ProviderId, task: Task): string { const all = this.modelsFor(id, task); return all.find((m) => !this.resting(id, m)) ?? all[0]; }
  /** One model did not answer a short while ago, so the others of this AI do its tasks. */
  private resting(id: ProviderId, model: string) { return (this.d.get<Record<string, number>>('aiModelsDown')?.[`${id} ${model}`] ?? 0) > this.now(); }

  route(id: ProviderId, task: Task = 'lead', animator: string = 'opus'): Route {
    const { effort, taskModels } = this.d.settings();
    const makes = task === 'lead' || task === 'build';
    if (id === 'claude') return { ...CLAUDE_ROUTE, model: makes ? taskModels.claude?.[task] ?? animator : CLAUDE_ROUTE.quick, effort };
    const p = this.place(id)!;
    const model = this.modelFor(id, task);
    const quick = makes ? this.modelFor(id, 'quick') : model;
    return {
      id, name: p.name, model, quick, effort, sees: this.saved(id).sees?.[model] ?? false,
      openai: { url: this.relay.address('openai', id), key: this.relay.token },
      env: {
        ANTHROPIC_BASE_URL: this.relay.address('claude', id), ANTHROPIC_AUTH_TOKEN: this.relay.token, ANTHROPIC_API_KEY: '',
        ...Object.fromEntries(['OPUS', 'SONNET', 'HAIKU', 'FABLE'].map((k) => [`ANTHROPIC_DEFAULT_${k}_MODEL`, k === 'HAIKU' ? quick : model])),
        CLAUDE_CODE_SUBAGENT_MODEL: model, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        ...(id === 'anthropic' ? {} : { CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: '1', CLAUDE_CODE_MAX_OUTPUT_TOKENS: '16000', CLAUDE_CODE_AUTO_COMPACT_WINDOW: '120000' }),
        ...(p.most ? { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '100000', CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: '45' } : {}), // 100000 is the lowest it takes.
      },
    };
  }

  // Limits

  private limits(): Record<string, number> { return this.d.get<Record<string, number>>('aiLimits') ?? {}; }
  limitedUntil(id: ProviderId): number | null { const t = this.limits()[id] ?? 0; return t > this.now() ? t : null; }
  /** The same, but only for a usage limit. An AI that does not answer has room, and is still no use. */
  spentUntil(id: ProviderId): number | null { const t = this.d.get<Record<string, number>>('aiSpent')?.[id] ?? 0; return t > this.now() ? t : null; }
  /** Remembers that an AI is at its limit, or cannot be used for another reason until then. Every channel shares it. */
  limited(id: ProviderId, until: number, why: 'limit' | 'access' = 'limit') {
    this.d.set('aiLimits', { ...this.limits(), [id]: until });
    if (why === 'limit') this.d.set('aiSpent', { ...this.d.get<Record<string, number>>('aiSpent'), [id]: until });
    this.d.changed();
  }
  /** It can be used again, as after a sign-in. A usage limit stays, because signing in again does not refill it. */
  accessible(id: ProviderId) { this.d.set('aiLimits', { ...this.limits(), [id]: this.d.get<Record<string, number>>('aiSpent')?.[id] ?? 0 }); }
  /** It did not answer. If it was only one of several models, the others go on. If not, the whole AI rests for a while. */
  unwell(e: DownError) {
    if (e.model) {
      const now = this.now();
      this.d.set('aiModelsDown', { ...Object.fromEntries(Object.entries(this.d.get<Record<string, number>>('aiModelsDown') ?? {}).filter(([, t]) => t > now)), [`${e.route} ${e.model}`]: now + REST });
      if (this.modelsFor(e.route, 'lead').some((m) => !this.resting(e.route, m))) { this.d.changed(); return; }
    }
    this.limited(e.route, this.now() + REST, 'access');
  }
  /** There is room again. */
  clearLimits(id: ProviderId) {
    this.d.set('aiModelsDown', Object.fromEntries(Object.entries(this.d.get<Record<string, number>>('aiModelsDown') ?? {}).filter(([k]) => !k.startsWith(`${id} `))));
    for (const k of ['aiLimits', 'aiSpent']) this.d.set(k, { ...this.d.get<Record<string, number>>(k), [id]: 0 });
  }

  /** The backups that are connected, in the owner's order. */
  private backups(): ProviderId[] {
    const s = this.d.settings();
    // With power control on, the owner can choose to sleep through a limit instead of working on with the backup.
    return s.powerControl && !s.backupKeepsAwake ? [] : s.backups.filter((id) => id !== s.provider && this.ready(id));
  }

  private first(who: 'claude' | 'hermes'): ProviderId {
    const s = this.d.settings();
    return who === 'hermes' && s.hermesProvider !== 'same' ? s.hermesProvider : s.provider;
  }

  /** Who does the work right now, or null while everyone is at their limit. */
  pick(who: 'claude' | 'hermes', task: Task = who === 'hermes' ? 'words' : 'lead', animator?: string): Route | null {
    for (const id of [this.first(who), ...this.backups()]) if (this.ready(id) && !this.limitedUntil(id)) return this.route(id, task, animator);
    return null;
  }

  /** The earliest time that someone can work again. */
  nextFree(who: 'claude' | 'hermes'): number {
    const times = [this.first(who), ...this.backups()].flatMap((id) => { const t = this.limitedUntil(id); return t ? [t] : []; });
    return times.length ? Math.min(...times) : this.now() + 60_000;
  }

  /** What is missing before anything can start, or null. A backup alone is enough while the first choice is signed out. */
  missing(): string | null {
    for (const who of ['claude', 'hermes'] as const) {
      const id = this.first(who);
      if (!this.ready(id) && !this.backups().length) return id === 'claude' ? 'Claude needs you to sign in' : `${preset(id)?.name ?? 'The AI'} is not connected`;
    }
    return null;
  }

  /** Says what really went wrong when an agent failed on this route. */
  explain(route: Route, e: Error): Error {
    if (route.id === 'claude') { if (e instanceof LimitError || e instanceof SignedOutError) e.route = 'claude'; return e; }
    if (e instanceof SignedOutError) return new KeyError(route.id, route.name);
    const until = this.relay.limitedUntil(route.id);
    if (e instanceof LimitError || (until && /\b402\b|credit|balance|quota|insufficient/i.test(e.message))) { const l = new LimitError(until ?? this.now() + 3_600_000); l.route = route.id; return l; }
    const t = this.relay.trouble(route.id, [route.model, route.quick]);
    return t ? new DownError(route.id, route.name, t.whole ? null : t.model, t.why) : e;
  }

  // Connecting

  private async list(p: Preset, key: string | null): Promise<ListedModel[]> {
    const r = await fetch(`${p.openai}/models`, { headers: key ? { authorization: `Bearer ${key}` } : {}, signal: AbortSignal.timeout(20_000) }).catch(() => {
      throw new Error(p.kind === 'local' ? `${p.name} is not running on this computer. Start it, then try again.` : `${p.name} could not be reached.`);
    });
    if (r.status === 401 || r.status === 403 || (r.status === 400 && /api.?key/i.test(await r.clone().text()))) throw new Error(`${p.name} did not accept this key.`);
    if (!r.ok) throw new Error(`${p.name} answered with an error (${r.status}).`);
    const j = await r.json() as { data?: Record<string, any>[]; models?: Record<string, any>[] };
    return (j.data ?? j.models ?? []).map((m) => ({
      id: String(m.id ?? m.name).replace(/^models\//, ''), created: typeof m.created === 'number' ? m.created : undefined, context: m.context_length ?? m.context_window ?? undefined,
      sees: m.architecture?.input_modalities ? m.architecture.input_modalities.includes('image') : undefined, free: m.tier ? m.tier === 'free' : undefined,
      tools: Array.isArray(m.supported_parameters) ? m.supported_parameters.includes('tools') : undefined,
    }));
  }

  /** One small question with a tool and a picture, the two things the work cannot do without. */
  private async probe(id: ProviderId, model: string): Promise<{ sees: boolean }> {
    const ask = async (picture: boolean) => {
      const r = await fetch(`${this.relay.address('claude', id)}/v1/messages`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': this.relay.token, 'anthropic-version': '2023-06-01' }, signal: AbortSignal.timeout(180_000),
        body: JSON.stringify({
          model, max_tokens: 2000, tools: [{ name: 'answer', description: 'Give the answer.', input_schema: { type: 'object', properties: { color: { type: 'string' } }, required: ['color'] } }],
          messages: [{ role: 'user', content: picture ? [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: BLUE } }, { type: 'text', text: 'What color is this picture? Reply only by calling the answer tool.' }] : 'What color is a clear daytime sky? Reply only by calling the answer tool.' }],
        }),
      });
      const text = await r.text();
      if (!r.ok) { let why = text; try { why = JSON.parse(text).error?.message ?? text; } catch { /* Plain text. */ } throw Object.assign(new Error(String(why).slice(0, 300)), { status: r.status }); }
      const call = (JSON.parse(text).content as { type: string; input?: { color?: string } }[]).find((c) => c.type === 'tool_use');
      return call ? String(call.input?.color ?? '').toLowerCase() : null;
    };
    let seen: string | null = null;
    if (!preset(id)?.blind) try { seen = await ask(true); } catch (e) { if ([401, 402, 403, 404, 429].includes((e as { status?: number }).status ?? 0)) throw e; }
    if (seen !== null) return { sees: seen.includes('blue') };
    if (await ask(false) === null) throw new Error('It does not use tools, so it cannot work in Blender.');
    return { sees: false };
  }

  /** Finds a model that works. With `wanted` only that one is tried. */
  async check(id: ProviderId, wanted: string | null): Promise<{ sees: boolean }> {
    const p = await this.reach(id);
    if (!p?.openai) throw new Error('Fill in the address first.');
    await this.relay.start();
    const listed = await this.list(p, this.key(p)).catch((e) => { if (wanted) return [] as ListedModel[]; throw e; });
    const ranked = rank(p, listed);
    this.save(id, { models: ranked.slice(0, 300) });
    if (!wanted && !ranked.length) throw new Error(p.kind === 'local' ? `${p.name} has no model yet. Download one there first.` : `${p.name} offers no model that can do this work.`);
    const why: string[] = [];
    for (const model of wanted ? [wanted] : ranked.slice(0, 4).map((m) => m.id)) {
      try {
        const { sees } = await this.probe(id, model);
        this.save(id, { ...(wanted ? {} : { auto: model, tasks: undefined }), sees: { ...this.saved(id).sees, [model]: sees } });
        this.clearLimits(id);
        this.d.changed();
        return { sees };
      } catch (e) { why.push(`${model}: ${(e as Error).message}`); this.relay.forgetTrouble(id, model); }
    }
    throw new Error(`No model answered. ${why[0]}`);
  }

  /** Looks for other models of this AI that suit single tasks better than the main one. Without a find the main one does everything. */
  async share(id: ProviderId): Promise<void> {
    const p = preset(id);
    const main = this.model(id);
    if (!p || p.kind === 'local' || !main || !this.ready(id)) return;
    await this.relay.start();
    const list = (this.saved(id).models ?? []).map((m) => m.id);
    const find = async (task: Task, wanted: string[], good: (r: { sees: boolean }) => boolean = () => true) => {
      for (const model of wanted.slice(0, 3)) {
        if (model === main) return;
        try {
          const r = await this.probe(id, model);
          this.save(id, { sees: { ...this.saved(id).sees, [model]: r.sees } });
          if (good(r)) return [task, model] as const;
        } catch { this.relay.forgetTrouble(id, model); /* The next one. */ }
      }
    };
    const found = await Promise.all([
      ...Object.entries(p.share ?? {}).map(([task, likes]) => find(task as Task, [...new Set(likes.flatMap((r) => list.filter((m) => r.test(m))))])),
      ...(p.blind || this.saved(id).sees?.[main] ? [] : [find('look', list.filter((m) => m !== main), (r) => r.sees)]),
    ]);
    if (!this.saved(id).auto) return; // Disconnected meanwhile.
    this.save(id, { tasks: Object.fromEntries(found.filter((f) => f !== undefined)) });
    this.d.changed();
  }
  /** Connected before there were models for single tasks. */
  unshared(): ProviderId[] { const s = this.d.settings(); return [...new Set([s.provider, s.hermesProvider, ...s.backups])].filter((id) => preset(id) && this.ready(id) && !this.saved(id).tasks); }

  async connect(id: ProviderId, key: string, url: string) {
    const p = preset(id);
    if (!p) throw new Error('There is no such AI.');
    const slot = `aiKey:${p.keyOf ?? p.id}`;
    const before = { key: this.d.secret(slot), saved: this.d.get(`ai:${id}`) };
    if (url.trim()) {
      let u: URL;
      try { u = new URL(url.trim()); } catch { throw new Error('That is not a web address.'); }
      // A key must not travel unprotected, except on the owner's own computer or network.
      if (u.protocol !== 'https:' && !(u.protocol === 'http:' && /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\]$|[\w-]+\.local$)/.test(u.hostname))) throw new Error('The address has to start with https.');
      this.save(id, { url: u.href.replace(/\/+$/, '') });
    }
    if (key.trim()) this.d.setSecret(slot, key.trim());
    try {
      if (p.kind !== 'local' && p.kind !== 'custom' && !this.d.secret(slot)) throw new Error('Paste your key first.');
      await this.check(id, null);
    } catch (e) { // A key that does not work is not kept.
      this.d.setSecret(slot, before.key);
      this.d.set(`ai:${id}`, before.saved);
      this.d.changed();
      throw e;
    }
  }

  forget(id: ProviderId) {
    const p = preset(id);
    if (!p) return;
    this.d.setSecret(`aiKey:${p.keyOf ?? p.id}`, null);
    for (const x of PRESETS) if (x.id === id || (p.keyOf ?? p.id) === (x.keyOf ?? x.id)) this.d.set(`ai:${x.id}`, null);
    this.d.changed();
  }

  private rest(id: ProviderId) { const t = this.limitedUntil(id); return { limitedUntil: t, down: t !== null && t !== this.d.get<Record<string, number>>('aiSpent')?.[id] }; }

  views(): ProviderView[] {
    return [
      { id: 'claude', name: 'Claude plan', note: 'The best videos. Uses your own Claude subscription.', kind: 'subscription', needsKey: false, hasKey: false, canGetKey: false, url: null, ready: this.ready('claude'), model: null, models: ['opus', 'sonnet'], sees: true, tasks: (['lead', 'build'] as const).map((task) => ({ task, model: this.d.settings().taskModels.claude?.[task] ?? this.d.settings().model, chosen: this.d.settings().taskModels.claude?.[task] ?? null })), ...this.rest('claude') },
      ...PRESETS.map((p): ProviderView => {
        const model = this.model(p.id);
        const local = p.kind === 'local' || p.kind === 'custom';
        return {
          id: p.id, name: p.name, note: p.note, kind: p.kind, needsKey: !local, hasKey: Boolean(this.key(p)), canGetKey: Boolean(p.keyPage) || p.id === 'deepai', warning: p.warning, url: local ? this.saved(p.id).url ?? p.openai.replace(/\/v1$/, '') : null,
          ready: this.ready(p.id), model, models: (this.saved(p.id).models ?? []).map((m) => m.id), sees: model ? this.saved(p.id).sees?.[model] ?? null : null,
          tasks: model ? ALL_TASKS.filter((t) => t !== 'look' || !p.blind).map((task) => ({ task, model: this.modelFor(p.id, task), chosen: this.d.settings().taskModels[p.id]?.[task] ?? null })) : [], ...this.rest(p.id),
        };
      }),
    ];
  }
}
