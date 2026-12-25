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
}

export interface RunResult { code: number; stdout: string; stderr: string; timedOut: boolean }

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

    const take = (stream: 'out' | 'err') => (chunk: string) => {
      buf[stream] = (buf[stream] + chunk).slice(-max);
      if (!opts.onLine) return;
      const lines = (partial[stream] + chunk).split(/\r?\n/);
      partial[stream] = lines.pop() ?? '';
      for (const l of lines) opts.onLine(l, stream);
    };
    child.stdout.setEncoding('utf8').on('data', take('out'));
    child.stderr.setEncoding('utf8').on('data', take('err'));

    let timer: NodeJS.Timeout | null = null;
    const limit = (left: number) => {
      const rate = pace();
      const step = Math.min(left / rate, 5000); // The rate can change on the way.
      timer = setTimeout(() => { if (left - step * rate > 1) limit(left - step * rate); else { timedOut = true; killTree(child); } }, step);
    };
    if (opts.timeoutMs) limit(opts.timeoutMs);
    const abort = () => killTree(child);
    opts.signal?.addEventListener('abort', abort);
    const done = () => { if (timer) clearTimeout(timer); opts.signal?.removeEventListener('abort', abort); };

    child.on('error', (e) => { done(); reject(e); });
    child.on('close', (code) => {
      done();
      if (opts.signal?.aborted) { reject(new Error('Stopped')); return; }
      for (const s of ['out', 'err'] as const) if (partial[s]) opts.onLine?.(partial[s], s);
      resolve({ code: code ?? -1, stdout: buf.out, stderr: buf.err, timedOut });
    });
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
