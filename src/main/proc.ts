import { spawn, type ChildProcess } from 'node:child_process';
import { constants, setPriority } from 'node:os';

export interface RunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  input?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  onLine?: (line: string, stream: 'out' | 'err') => void;
  /** Keep only the end of each stream, so a chatty render cannot exhaust memory. */
  maxOutput?: number;
  /** Notices when the program gets nowhere, long before its time is up. */
  watch?: Watch;
}

export interface RunResult { code: number; stdout: string; stderr: string; timedOut: boolean; /** It was ended because it got nowhere. */ stalled?: Stall | null }

/** What a program had been doing when it was given up: it said nothing new for so many minutes, and used the processor meanwhile or not. */
export interface Stall { minutes: number; busy: boolean }

/** Milliseconds, as seen once a minute. While the computer sleeps, no time passes here. */
export interface Still {
  /** Since the last news. */
  wall: number;
  /** The same for work that the low gear slows down. There, only a third of the time counts. */
  quiet: number;
  /** How much of `quiet` went by without use of the processor. */
  idle: number;
  /** How long ago the last look was, what it adds to `quiet`, and what it takes from the time limit. */
  passed: number; step: number; paced: number;
}

export interface Watch {
  /** Whether a line shows that it goes on. Without this, every line does. */
  news?: (line: string) => boolean;
  /** Called once a minute. `stuck` ends the program, `news` says that it goes on although it printed nothing. */
  look: (s: Still) => 'stuck' | 'news' | null;
  /** Whether it matters right now if the processor is used. Asking costs a moment. */
  processor?: () => boolean;
  everyMs?: number;
}

/** The low gear leaves a program a quarter of the processors. Waiting three times as long is fair, and five times is too long to stand still. */
const LOW_SHARE = 1 / 3;
/** Less than a twentieth of one processor is standing still. */
const IDLE_SHARE = .05;
/** After a program has ended, or was ended, something it started can hold on to its output for good. */
const LET_GO_MS = 10_000;

const children = new Set<ChildProcess>();

/** Ends a process and everything it started. */
export function killTree(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill());
  } else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
  }
}

/** How many programs Hydrogen has running right now. */
export function running() { return children.size; }

export function killAll() { for (const c of children) killTree(c); }

/** Spawns without a shell. The caller owns the child; it is still ended when the app quits. */
export function start(cmd: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}) {
  const child = spawn(cmd, args, {
    cwd: opts.cwd, env: opts.env ?? process.env, windowsHide: true, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'],
  });
  children.add(child);
  child.on('close', () => children.delete(child));
  child.on('error', () => children.delete(child));
  return child;
}

/**
 * Lets everything the owner does go first. Whatever the process starts later inherits this, on Windows too,
 * so it also reaches Blender and the apps that Claude Code starts by itself.
 */
export function stepBack(pid = 0) { try { setPriority(pid, constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* It has ended already. */ } }

/** PowerShell 5 stumbles over the module folders of a newer PowerShell. */
export const powershellEnv = (): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toLowerCase() !== 'psmodulepath'));

/** Seconds of processor time that a program and everything it started have used, or null when the system does not say. */
export async function processorTime(pid: number): Promise<number | null> {
  try {
    const [cmd, args, unit] = process.platform === 'win32'
      ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,KernelModeTime,UserModeTime | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.KernelModeTime + $_.UserModeTime)" }'], 1e-7] as const
      : ['ps', ['-A', '-o', 'pid=,ppid=,cputimes='], 1] as const;
    const r = await run(cmd, [...args], { env: powershellEnv(), timeoutMs: 30_000 });
    const rows = r.stdout.trim().split(/\r?\n/).map((l) => l.trim().split(/\s+/).map(Number));
    const family = new Set([pid]);
    for (let size = 0; size !== family.size;) { size = family.size; for (const [p, parent] of rows) if (family.has(parent)) family.add(p); }
    const mine = rows.filter(([p]) => family.has(p));
    return mine.length ? mine.reduce((n, x) => n + x[2], 0) * unit : null;
  } catch { return null; }
}

/** Looks at a program once a minute until it is stuck or `stop` is called. */
function observe(pid: number, w: Watch, stuck: (s: Stall) => void) {
  const every = w.everyMs ?? 60_000;
  let [wall, quiet, idle] = [0, 0, 0];
  let compared = 0; // How much of `quiet` the processor time is known for.
  let used: { at: number; seconds: number } | null = null;
  let last = Date.now();
  let over = false;
  let timer: NodeJS.Timeout;
  const heard = () => { wall = quiet = idle = compared = 0; used = null; };
  const look = async () => {
    // A computer that slept did not stand still.
    const passed = Math.min(Date.now() - last, 2 * every);
    last = Date.now();
    const step = passed * (pace() < 1 ? LOW_SHARE : 1);
    wall += passed;
    quiet += step;
    if (wall > 2 * every && (w.processor?.() ?? true)) {
      const seconds = await processorTime(pid);
      if (over) return;
      const now = Date.now();
      if (seconds !== null && used) compared += step;
      // Something that was running has ended when it is less than before.
      if (seconds !== null && used && seconds >= used.seconds && seconds - used.seconds < ((now - used.at) / 1000) * IDLE_SHARE) idle += step; else if (used || seconds === null) idle = 0;
      used = seconds === null ? null : { at: now, seconds };
    }
    const what = w.look({ wall, quiet, idle, passed, step, paced: passed * pace() });
    if (what === 'stuck') { over = true; stuck({ minutes: Math.round(wall / 60_000), busy: !compared || idle < compared / 2 }); return; }
    if (what === 'news') heard();
    timer = setTimeout(look, every);
  };
  timer = setTimeout(look, every);
  return { heard, stop: () => { over = true; clearTimeout(timer); } };
}

/** Set once by each process: how fast time limits run, and who takes in the programs that are started. */
let pace = () => 1;
let takeIn = (_pid: number) => {};
export function govern(how: { pace?: () => number; takeIn?: (pid: number) => void }) { pace = how.pace ?? pace; takeIn = how.takeIn ?? takeIn; }

/** Runs a program in the background and waits for its end. */
export function run(cmd: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) { reject(new Error('Stopped')); return; }
    const max = opts.maxOutput ?? 4_000_000;
    const child = start(cmd, args, opts);
    if (child.pid) { stepBack(child.pid); takeIn(child.pid); }
    const buf = { out: '', err: '' };
    const partial = { out: '', err: '' };
    let timedOut = false;
    let stalled: Stall | null = null;
    let ended = false;

    const take = (stream: 'out' | 'err') => (chunk: string) => {
      buf[stream] = (buf[stream] + chunk).slice(-max);
      if (!opts.watch?.news) watching?.heard();
      if (!opts.onLine && !opts.watch?.news) return;
      const lines = (partial[stream] + chunk).split(/\r?\n/);
      partial[stream] = lines.pop() ?? '';
      for (const l of lines) { if (opts.watch?.news?.(l)) watching?.heard(); opts.onLine?.(l, stream); }
    };
    child.stdout.setEncoding('utf8').on('data', take('out'));
    child.stderr.setEncoding('utf8').on('data', take('err'));

    let letGo: NodeJS.Timeout | null = null;
    /** Ends it, and does not wait for good: Windows cannot end a program that hangs in a driver. */
    const kill = () => { killTree(child); letGo ??= setTimeout(() => finish(child.exitCode), LET_GO_MS); };
    const watching = opts.watch && child.pid ? observe(child.pid, opts.watch, (s) => { stalled = s; kill(); }) : null;
    let timer: NodeJS.Timeout | null = null;
    const limit = (left: number) => {
      const rate = pace();
      const step = Math.min(left / rate, 5000); // The rate can change on the way.
      timer = setTimeout(() => { if (left - step * rate > 1) limit(left - step * rate); else { timedOut = true; kill(); } }, step);
    };
    if (opts.timeoutMs) limit(opts.timeoutMs);
    const abort = () => kill();
    opts.signal?.addEventListener('abort', abort);
    const done = () => { ended = true; if (timer) clearTimeout(timer); if (letGo) clearTimeout(letGo); watching?.stop(); opts.signal?.removeEventListener('abort', abort); };

    child.on('error', (e) => { if (ended) return; done(); reject(e); });
    const finish = (code: number | null) => {
      if (ended) return;
      done();
      children.delete(child);
      for (const s of [child.stdin, child.stdout, child.stderr]) s.destroy();
      if (opts.signal?.aborted) { reject(new Error('Stopped')); return; }
      for (const s of ['out', 'err'] as const) if (partial[s]) opts.onLine?.(partial[s], s);
      resolve({ code: code ?? -1, stdout: buf.out, stderr: buf.err, timedOut, stalled });
    };
    child.on('close', finish);
    child.on('exit', (code) => { if (!ended) { if (letGo) clearTimeout(letGo); letGo = setTimeout(() => finish(code), LET_GO_MS); } });
    child.stdin.on('error', () => {}); // The process may exit before reading its input.
    child.stdin.end(opts.input ?? '');
  });
}

/**
 * The environment for Claude Code and Hermes. Inherited Anthropic keys or endpoints would
 * silently override the account the user signed in with, so they are dropped. So is what npm sets for its own
 * scripts: Hermes' installer refuses to go on when it seems to run inside another package manager.
 */
export function agentEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(ANTHROPIC_|CLAUDE_CODE_|CLAUDECODE$|ELECTRON_|npm_)/i.test(k)) continue;
    env[k] = v;
  }
  return { ...env, ...extra };
}
