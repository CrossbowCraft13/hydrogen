import { createHash } from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { dirname, join, relative } from 'node:path';
import { agentEnv, killTree, run, start } from '../proc';

/** The exact version that was read and tested. `files` is the fingerprint of everything in it. */
const COMMIT = 'e86a9e487c6f9b154801c71132377000e6d950c4';
const PINNED = { archive: `https://codeload.github.com/lavabyte/deepai-gateway/tar.gz/${COMMIT}`, files: '3cec6ebb9aaa6c21bdbcc9383d6a9ad8b2e60a3d3f5ee0c1ab4683d5ee96ad08', registry: 'https://registry.npmjs.org/' };

const WIN = process.platform === 'win32';
/** Ends the gateway when Hydrogen is gone, even after a crash. */
const TOGETHER = 'data:text/javascript,process.stdin.on("end",()=>process.exit()).on("error",()=>process.exit()).resume()';
/** Windows can hold a new file for a moment while it is scanned. */
const GONE = { recursive: true, force: true, maxRetries: 5, retryDelay: 200 } as const;

/** One value for all files below a folder. GitHub may pack the same files differently, so the archive itself has no fixed checksum. */
export function fingerprint(dir: string): string {
  const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => !f.isDirectory()).map((f) => join(f.parentPath, f.name));
  const lines = files.map((f) => `${relative(dir, f).replaceAll('\\', '/')} ${createHash('sha256').update(readFileSync(f)).digest('hex')}`);
  return createHash('sha256').update(lines.sort().join('\n')).digest('hex');
}

async function download(url: string): Promise<Buffer> {
  const r = await fetch(url, { signal: AbortSignal.timeout(5 * 60_000) }).catch(() => { throw new Error('there is no connection'); });
  if (!r.ok) throw new Error(`${new URL(url).hostname} answered ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

async function untar(file: string, into: string) {
  mkdirSync(into, { recursive: true });
  const x = await run(WIN ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar', ['-xzf', file, '-C', into, '--strip-components=1'], { timeoutMs: 5 * 60_000 });
  if (x.code !== 0) throw new Error(`a file could not be unpacked: ${x.stderr.slice(-200)}`);
}

/**
 * DeepAI Gateway, a separate program that makes DeepAI look like any other AI. It is only downloaded when the owner
 * chooses it, runs only while it is needed, and answers only to programs on this computer. Hydrogen's own copy of
 * Node runs it, so nothing else has to be installed.
 */
export class Gateway {
  private child: ChildProcess | null = null;
  private url = '';
  private starting: Promise<string> | null = null;

  constructor(
    private readonly programs: string,
    /** Its database, which holds the sign-in at DeepAI. */
    private readonly data: string,
    private readonly source: typeof PINNED = PINNED,
  ) {}

  /** Installs it if needed, starts it if needed, and gives its address. */
  start(): Promise<string> {
    if (this.child) return Promise.resolve(this.url);
    return this.starting ??= this.launch().finally(() => { this.starting = null; });
  }

  private async launch(): Promise<string> {
    const dir = join(this.programs, `deepai-gateway-${COMMIT.slice(0, 8)}`);
    if (!existsSync(join(dir, 'server.js'))) await this.install(dir).catch((e) => { throw new Error(`DeepAI Gateway could not be installed: ${(e as Error).message}.`); });
    mkdirSync(this.data, { recursive: true });
    const port = await free(8787).catch(() => free(0));
    const child = start(process.execPath, ['--import', TOGETHER, 'server.js'], {
      cwd: dir,
      env: agentEnv({
        ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '', HOST: '127.0.0.1', PORT: String(port), GITHUB_NOTICE: '0', LOG_REQUESTS: '0',
        DATABASE: join(this.data, 'deepai.db'), PRICING_CACHE: join(this.data, 'pricing.json'),
      }),
    });
    let said = '';
    let ended = false;
    for (const s of [child.stdout, child.stderr]) s.setEncoding('utf8').on('data', (t: string) => { said = (said + t).slice(-2000); });
    const over = () => { ended = true; if (this.child === child) this.child = null; };
    child.on('close', over).on('error', over);
    const url = `http://127.0.0.1:${port}`;
    for (const until = Date.now() + 60_000; Date.now() < until && !ended;) {
      if (await fetch(`${url}/healthz`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false) && !ended) { this.child = child; return this.url = url; }
      await new Promise((r) => setTimeout(r, 200));
    }
    killTree(child);
    throw new Error(`DeepAI Gateway did not start. ${said.trim().split('\n').at(-1) ?? ''}`.trim());
  }

  private async install(dir: string) {
    const temp = `${dir}.partial`;
    rmSync(temp, GONE);
    mkdirSync(temp, { recursive: true });
    try {
      const app = join(temp, 'app');
      const archive = join(temp, 'app.tgz');
      writeFileSync(archive, await download(this.source.archive));
      await untar(archive, app);
      if (fingerprint(app) !== this.source.files) throw new Error('the download was not the expected version, so it was thrown away');
      // Its own list says which parts it needs and what each must look like. No install scripts are run.
      const lock = JSON.parse(readFileSync(join(app, 'package-lock.json'), 'utf8')) as { packages: Record<string, { resolved: string; integrity: string; dev?: boolean }> };
      const parts = Object.entries(lock.packages).filter(([path, p]) => path && !p.dev);
      const next = async () => {
        for (let part = parts.pop(); part; part = parts.pop()) {
          const [path, { resolved, integrity }] = part;
          const bytes = await download(resolved.replace(PINNED.registry, this.source.registry));
          if (`sha512-${createHash('sha512').update(bytes).digest('base64')}` !== integrity) throw new Error('a part did not match its checksum, so it was thrown away');
          const file = join(temp, `${path.replaceAll('/', '+')}.tgz`);
          writeFileSync(file, bytes);
          await untar(file, join(app, path));
        }
      };
      const done = await Promise.allSettled(Array.from({ length: 6 }, next));
      const bad = done.find((d) => d.status === 'rejected');
      if (bad) throw bad.reason;
      rmSync(dir, GONE);
      renameSync(app, dir);
      for (const old of readdirSync(dirname(dir))) if (/^deepai-gateway-\w+$/.test(old) && join(dirname(dir), old) !== dir) rmSync(join(dirname(dir), old), GONE);
    } finally { rmSync(temp, GONE); }
  }

  async stop(): Promise<void> {
    await this.starting?.catch(() => {});
    const child = this.child;
    if (!child) return;
    const closed = new Promise<void>((r) => { child.once('close', () => r()); });
    killTree(child);
    await closed;
  }

  /** Stops it and deletes the sign-in it keeps. */
  async remove() { await this.stop(); rmSync(this.data, GONE); }
}

/** Fails when another program uses the port. 0 finds any free one. */
function free(port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject).listen(port, '127.0.0.1', () => { const p = (s.address() as AddressInfo).port; s.close(() => resolve(p)); });
  });
}
