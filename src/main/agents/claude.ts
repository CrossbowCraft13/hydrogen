import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { agentEnv, killTree, run, start } from '../proc';
import { preset } from '../providers/presets';
import { CLAUDE_ROUTE, type Route } from '../providers/router';
import type { Job } from '../studio/mcp';
import { GAVE_UP, readPulse } from '../studio/notes';
import { nameOf } from './apps';
import { classify, LimitError, StalledError } from './errors';

export interface ClaudeAccount { signedIn: boolean; email: string | null; plan: string | null }

/** A craft app Claude can drive: its command-line tool speaks MCP. */
export interface CraftServer { id: string; command: string; args: string[]; env?: Record<string, string> }

export interface ProduceOptions {
  job: Job;
  prompt: string;
  via: Route;
  /** For one Claude of a team: the only folder it may write to. */
  folder?: string;
  sessionId: string | null;
  craft: CraftServer[];
  signal: AbortSignal;
  /** Milliseconds of work after which Claude is stopped to think again. Rendering counts a third, waiting for a turn not at all. */
  patience?: number;
  onSession: (id: string) => void;
  onActivity: (text: string) => void;
}

/** What Claude should remember about a channel comes from Hermes. Its own notes would only cost usage. */
const QUIET = { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' };
const MIN = 60_000;
const HOUR = 60 * MIN;
/** How long nothing may happen while Claude works, in milliseconds. */
const PATIENCE = {
  /** For the first word of an answer, or the next one. An AI on the owner's own computer reads slowly. */
  ai: 20 * MIN, local: 60 * MIN,
  /** Hydrogen's own tools give a sign of life all the time, and watch over Blender and ffmpeg themselves. */
  tools: 10 * MIN,
  /** An ArtCraft app that does not use the processor, and one that does. */
  idle: 10 * MIN, app: 45 * MIN,
  /** Claude has said its last word, but something it started does not end. */
  ending: 2 * MIN,
  everyMs: MIN,
};
/** The tools have limits of their own, and those run slower while Hydrogen holds back. */
const LONG = String(48 * HOUR);

/** Automatic leaves the choice to Claude Code, which has a good default for every model. */
const effortArgs = (via: Route) => (via.effort === 'auto' ? [] : ['--effort', via.effort]);

type Window = { utilization?: number | null; resets_at?: string | null } | null;
/** What Claude Code knows about the plan. Its makers may still change the form, so nothing in it is taken for granted. */
export type PlanLimits = { [window: string]: unknown; model_scoped?: ({ display_name?: string } & NonNullable<Window>)[] } | null | undefined;

/**
 * When the plan can be used again: a time while a limit is reached, null while there is room, undefined when it is not known.
 * Extra usage, which costs money, does not count as room.
 */
export function planUntil(limits: PlanLimits, model: string, now: number): number | null | undefined {
  if (!limits) return undefined;
  // Small questions, and Hermes, always use Sonnet.
  const models = ['sonnet', model];
  const windows = [
    ...['five_hour', 'seven_day', ...models.map((m) => `seven_day_${m}`)].map((k) => limits[k] as Window),
    ...(limits.model_scoped ?? []).filter((w) => models.some((m) => w.display_name?.toLowerCase().includes(m))),
  ].filter((w) => typeof w?.utilization === 'number');
  if (!windows.length) return undefined;
  const ends = windows.filter((w) => w!.utilization! >= 100).map((w) => { const t = Date.parse(w!.resets_at ?? ''); return Number.isNaN(t) ? now + HOUR : t + MIN; }).filter((t) => t > now);
  return ends.length ? Math.max(...ends) : null;
}

/** The last line of Claude Code's output. */
type Ending = { is_error?: boolean; result?: string; errors?: string[] };

export class Claude {
  constructor(
    private readonly bin: () => string | null,
    /** How to start the studio tools: Hydrogen's own executable running as Node. */
    private readonly studio: { command: string; args: string[]; env: Record<string, string> },
    private readonly env: NodeJS.ProcessEnv = {},
    private readonly patience: Partial<typeof PATIENCE> = {},
  ) {}

  private command(): string {
    const bin = this.bin();
    if (!bin) throw new Error('Claude Code is not installed.');
    return bin;
  }

  /** Who is signed in, or null when Claude Code did not answer, as on a very busy computer. */
  async account(): Promise<ClaudeAccount | null> {
    if (!this.bin()) return { signedIn: false, email: null, plan: null };
    try {
      const r = await run(this.command(), ['auth', 'status'], { env: agentEnv(this.env), timeoutMs: 30_000 });
      const s = JSON.parse(r.stdout);
      return { signedIn: Boolean(s.loggedIn), email: s.email ?? null, plan: s.subscriptionType ?? null };
    } catch { return null; }
  }

  /** Asks how full the owner's plan is, see `planUntil`. No model answers this, so it uses nothing of the plan. */
  async planUntil(model: string): Promise<number | null | undefined> {
    try {
      const r = await run(this.command(), [
        '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--no-session-persistence',
      ], { cwd: tmpdir(), env: agentEnv({ ...QUIET, ...this.env }), input: `${JSON.stringify({ type: 'control_request', request_id: 'plan', request: { subtype: 'get_usage', skip_behaviors: true } })}\n`, timeoutMs: MIN });
      const line = r.stdout.split(/\r?\n/).find((l) => l.includes('"control_response"'));
      return line ? planUntil(JSON.parse(line).response?.response?.rate_limits, model, Date.now()) : undefined;
    } catch { return undefined; }
  }

  /**
   * Runs Claude Code's own sign-in, which opens the browser. Hydrogen never sees the password or token.
   * If the browser shows a code instead of returning by itself, pass it to `submitCode`.
   */
  signIn(onUrl: (url: string) => void) {
    const child = start(this.command(), ['auth', 'login'], { env: agentEnv(this.env) });
    let log = '';
    let sent = false;
    const read = (chunk: string) => {
      log = (log + chunk).slice(-20_000);
      const url = /https:\/\/\S+/.exec(log.replace(/\u001b\[[0-9;?]*[a-zA-Z]/g, ''))?.[0];
      if (url && !sent && /\s/.test(log.slice(log.indexOf(url) + url.length))) { sent = true; onUrl(url); }
    };
    child.stdout.setEncoding('utf8').on('data', read);
    child.stderr.setEncoding('utf8').on('data', read);
    const timer = setTimeout(() => killTree(child), 10 * 60_000);
    const done = new Promise<void>((resolve, reject) => {
      child.on('error', reject);
      child.on('close', (code) => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error('The sign-in was not finished.')); });
    });
    return {
      done,
      submitCode: (code: string) => { child.stdin.write(`${code.trim()}\n`); },
      cancel: () => killTree(child),
    };
  }

  /** One question, one structured answer, no tools. */
  async ask<T>(prompt: string, schema: z.ZodType<T>, via: Route = CLAUDE_ROUTE, signal?: AbortSignal): Promise<T> {
    const r = await run(this.command(), [
      '-p', '--output-format', 'json', '--model', via.quick, '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--no-session-persistence',
      '--json-schema', JSON.stringify(z.toJSONSchema(schema, { target: 'draft-7' })),
    ], { cwd: tmpdir(), env: agentEnv({ ...QUIET, ...this.env, ...via.env }), input: prompt, timeoutMs: 10 * 60_000, signal });
    let out: { is_error?: boolean; result?: string; structured_output?: unknown };
    try { out = JSON.parse(r.stdout); } catch { throw classify(r.stderr || r.stdout || 'Claude did not answer.', Date.now()); }
    if (out.is_error) throw classify(String(out.result ?? ''), Date.now());
    return schema.parse(out.structured_output);
  }

  /** Describes a picture. This Claude has no tools and knows nothing about how the picture was made. */
  async look(image: string, question: string, via: Route = CLAUDE_ROUTE, signal?: AbortSignal): Promise<string> {
    const message = { type: 'user', message: { role: 'user', content: [
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: readFileSync(image).toString('base64') } },
      { type: 'text', text: question },
    ] } };
    const r = await run(this.command(), [
      '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--model', via.quick,
      '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--no-session-persistence',
    ], { cwd: tmpdir(), env: agentEnv({ ...QUIET, ...this.env, ...via.env }), input: `${JSON.stringify(message)}\n`, timeoutMs: 10 * 60_000, signal });
    const events = r.stdout.split(/\r?\n/).flatMap((l) => { try { return [JSON.parse(l) as { type?: string; is_error?: boolean; result?: string }]; } catch { return []; } });
    const out = events.findLast((e) => e.type === 'result');
    if (!out || out.is_error || !out.result) throw classify(String(out?.result ?? '') || r.stderr || 'Claude did not answer.', Date.now());
    return out.result;
  }

  /** Lets Claude work on a video on its own. Resumes the same session when there is one. Returns what it said at the end. */
  async produce(o: ProduceOptions): Promise<string> {
    const { dir } = o.job;
    // Claudes that work side by side each have their own settings and progress.
    const internal = join(dir, '.hydrogen', ...(o.job.part ? [o.job.part] : []));
    mkdirSync(internal, { recursive: true });
    const jobFile = join(internal, 'job.json');
    writeFileSync(jobFile, JSON.stringify(o.job));
    const mcp = join(internal, 'mcp.json');
    writeFileSync(mcp, JSON.stringify({
      mcpServers: {
        hydrogen: { command: this.studio.command, args: this.studio.args, env: { ...this.studio.env, HYDROGEN_JOB: jobFile } },
        ...Object.fromEntries(o.craft.map((c) => [c.id, { command: c.command, args: c.args, ...(c.env ? { env: c.env } : {}) }])),
      },
    }));

    const args = [
      '-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--model', o.via.model, ...effortArgs(o.via),
      '--tools', 'Read,Write,Edit,Glob,Grep',
      // No shell. Anything that is not listed is refused without asking.
      '--permission-mode', 'dontAsk',
      '--allowedTools', ['Read(./**)', `Edit(./${o.folder ? `${o.folder}/` : ''}**)`, 'Glob', 'Grep', 'mcp__hydrogen', ...o.craft.map((c) => `mcp__${c.id}`)].join(','),
      '--mcp-config', mcp, '--strict-mcp-config', '--setting-sources', '',
      ...(o.sessionId ? ['--resume', o.sessionId] : []),
    ];

    let result: Ending | null = null;
    let resetsAt: number | undefined;
    let session = o.sessionId;
    const wait = { ...PATIENCE, ...this.patience };
    const ai = ['local', 'custom'].includes(preset(o.via.id)?.kind ?? '') ? wait.local : wait.ai;
    /** The tools that Claude is waiting for, by the id of the call. */
    const open = new Map<string, string>();
    const apps = () => [...open.values()].filter((t) => t.startsWith('mcp__'));
    const own = () => apps().some((t) => t.startsWith('mcp__hydrogen__'));
    let pulse = readPulse(dir, o.job.part)?.at;
    let [worked, passed] = [0, 0];
    let stuck = 'program' as StalledError['kind'];
    const stop = (kind: StalledError['kind']) => { stuck = kind; return 'stuck' as const; };
    // When the plan is used up, Claude Code can go on with extra usage, which costs money. Hydrogen waits for the plan instead.
    const paid = new AbortController();
    const r = await run(this.command(), args, {
      cwd: dir,
      env: agentEnv({ ...QUIET, MCP_TOOL_TIMEOUT: LONG, MCP_TIMEOUT: '60000', ...this.env, ...o.via.env }),
      input: o.prompt,
      timeoutMs: 10 * 3_600_000,
      signal: AbortSignal.any([o.signal, paid.signal]),
      watch: {
        everyMs: wait.everyMs,
        // While it asks again and again, Claude Code only reports that it is asking.
        news: (line) => line.startsWith('{') && !/^\{"type":"system","subtype":"(?:status|api_retry)"/.test(line),
        processor: () => apps().length > 0 && !own(),
        look: (s) => {
          if (result) return s.wall >= wait.ending ? 'stuck' : null;
          const p = own() ? readPulse(dir, o.job.part) : null;
          passed += s.passed;
          worked += s.step * (p?.doing === 'waiting' ? 0 : p?.doing === 'rendering' ? 1 / 3 : 1);
          if (p && p.at !== pulse) { pulse = p.at; return 'news'; }
          if (own()) return s.wall >= wait.tools ? stop('program') : null;
          if (apps().length) return s.idle >= wait.idle || s.quiet >= wait.app ? stop('program') : null;
          if (s.wall >= ai) return stop('ai');
          return o.patience && worked >= o.patience ? stop('long') : null;
        },
      },
      onLine: (line, stream) => {
        if (stream !== 'out' || !line.startsWith('{')) return;
        let e: any;
        try { e = JSON.parse(line); } catch { return; }
        if (e.session_id && e.session_id !== session) { session = e.session_id; o.onSession(e.session_id); }
        // Claude works on without an app that did not start, and would never mention it.
        if (e.type === 'system' && e.subtype === 'init') for (const s of e.mcp_servers ?? []) if (s.status === 'failed' && o.craft.some((c) => c.id === s.name)) o.onActivity(`${nameOf(s.name)} did not start`);
        if (e.type === 'result') result = e;
        if (e.type === 'rate_limit_event') {
          const extra = o.via.id === 'claude' && Boolean(e.rate_limit_info?.isUsingOverage);
          if (extra || e.rate_limit_info?.status === 'rejected') resetsAt = Number(e.rate_limit_info.resetsAt) * 1000 || undefined;
          if (extra) paid.abort();
        }
        if (e.type === 'assistant' && !e.parent_tool_use_id) {
          for (const c of e.message?.content ?? []) if (c.type === 'tool_use') { const t = describeTool(c.name, c.input ?? {}); open.set(c.id, c.name); if (t) o.onActivity(t); }
        }
        if (e.type === 'user') for (const c of Array.isArray(e.message?.content) ? e.message.content : []) if (c.type === 'tool_result') {
          open.delete(c.tool_use_id);
          const said = typeof c.content === 'string' ? c.content : (c.content ?? []).map((x: { text?: string }) => x.text ?? '').join('\n');
          // The first sentence is for the owner. The advice after it is for Claude.
          if (c.is_error && said.startsWith(GAVE_UP)) o.onActivity(said.split(/\.(?:\s|$)/)[0].slice(0, 300));
        }
      },
    }).catch((e) => { throw paid.signal.aborted && !o.signal.aborted ? new LimitError(resetsAt && resetsAt > Date.now() ? resetsAt : Date.now() + HOUR) : e; });
    const final = result as Ending | null;
    if (r.stalled && !final) throw new StalledError(stuck, stuck === 'long' ? Math.round(passed / MIN) : r.stalled.minutes, [...new Set(apps().map(programOf))].join(' and '));
    if (!final) throw classify(r.stderr || (r.timedOut ? 'Claude ran out of time.' : r.stdout.slice(-600)), Date.now(), resetsAt);
    // What went wrong before the first answer, such as a conversation that is gone, is only in `errors`.
    if (final.is_error) throw classify(final.result || final.errors?.join('\n') || r.stderr, Date.now(), resetsAt);
    return String(final.result ?? '');
  }
}

/** The program behind a tool. */
const programOf = (tool: string) => { const [, server, name] = tool.split('__'); return server === 'hydrogen' ? { blender: 'Blender', narrate: 'FilmCraft', find_footage: 'yt-dlp', fetch_footage: 'yt-dlp' }[name] ?? 'ffmpeg' : nameOf(server); };

/** A tool call in plain words, for the activity list. */
export function describeTool(name: string, input: Record<string, any>): string | null {
  const file = String(input.file_path ?? input.path ?? input.script ?? input.out ?? '').split(/[\\/]/).pop();
  switch (name) {
    case 'Write': return `Writing ${file}`;
    case 'Edit': return `Changing ${file}`;
    case 'mcp__hydrogen__blender': return `Running ${file} in Blender`;
    case 'mcp__hydrogen__narrate': return 'Recording narration';
    case 'mcp__hydrogen__ffmpeg': return 'Editing picture and sound';
    case 'mcp__hydrogen__find_footage': return 'Looking for footage with yt-dlp';
    case 'mcp__hydrogen__fetch_footage': return 'Downloading footage with yt-dlp';
    case 'mcp__hydrogen__look': return `Looking at ${file}`;
    case 'mcp__hydrogen__check_final': return 'Checking the finished video';
  }
  const craft = /^mcp__(\w+?)craft__/.exec(name);
  return craft ? `Working in ${nameOf(`${craft[1]}craft`)}` : null;
}
