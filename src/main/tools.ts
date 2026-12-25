import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ToolStatus } from '../shared/types';
import type { CraftServer } from './agents/claude';
import { agentEnv, run } from './proc';

export interface CraftApp { id: string; name: string; install: boolean; version: string; url: string; bytes: number; sha256: string; args: string[] }

const WIN = process.platform === 'win32';
const EXE = WIN ? '.exe' : '';
const BLENDER_SITE = 'https://download.blender.org/release/';
const YTDLP_SITE = 'https://github.com/yt-dlp/yt-dlp/releases';

type Progress = (detail: string, fraction?: number) => void;

function first(paths: (string | undefined)[]): string | null { return paths.find((p): p is string => Boolean(p) && existsSync(p!)) ?? null; }
function list(dir: string): string[] { try { return readdirSync(dir); } catch { return []; } }
function onPath(name: string): string[] { return (process.env.PATH ?? '').split(delimiter).filter(Boolean).map((d) => join(d.replace(/^"|"$/g, ''), name)); }
/** Compares dotted versions numerically: 4.10 is newer than 4.5. */
export function newer(a: string, b: string) {
  const [x, y] = [a, b].map((v) => (v.match(/\d+/g) ?? []).map(Number));
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

/** Finds the programs Hydrogen works with, and installs the missing ones for this user only. */
export class Tools {
  private readonly status = new Map<string, ToolStatus>();
  private readonly cache = new Map<string, string>();

  constructor(
    /** Where Hydrogen keeps programs it downloads itself. */
    private readonly dir: string,
    readonly craft: CraftApp[],
    private readonly changed: () => void,
  ) { mkdirSync(dir, { recursive: true }); }

  // Finding

  private find(id: string, paths: () => (string | undefined)[]): string | null {
    const known = this.cache.get(id);
    if (known && existsSync(known)) return known;
    const found = first(paths());
    if (found) this.cache.set(id, found); else this.cache.delete(id);
    return found;
  }

  claude = () => this.find('claude', () => [
    process.env.HYDROGEN_CLAUDE,
    join(homedir(), '.local', 'bin', `claude${EXE}`),
    ...onPath(`claude${EXE}`),
    // The npm package keeps the real program behind a .cmd wrapper, which cannot be started safely with arguments.
    ...(WIN && process.env.APPDATA ? [join(process.env.APPDATA, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe')] : []),
  ]);

  hermes = () => this.find('hermes', () => {
    const root = join(process.env.LOCALAPPDATA ?? '', 'hermes');
    return [
      process.env.HYDROGEN_HERMES,
      ...(WIN ? [join(root, 'bin', 'hermes.exe'), join(root, 'hermes-agent', 'venv', 'Scripts', 'hermes.exe'), join(root, 'hermes-agent', '.venv', 'Scripts', 'hermes.exe')] : [join(homedir(), '.local', 'bin', 'hermes')]),
      ...onPath(`hermes${EXE}`),
    ];
  });

  blender = () => this.find('blender', () => {
    const own = list(join(this.dir, 'blender')).sort(newer).reverse().map((d) => join(this.dir, 'blender', d, `blender${EXE}`));
    const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean) as string[];
    const installed = roots.flatMap((r) => list(join(r, 'Blender Foundation')).map((d) => [d, join(r, 'Blender Foundation', d, 'blender.exe')] as const))
      .sort((a, b) => newer(b[0], a[0]))
      .filter(([name]) => newer(name, '4.0') >= 0).map(([, p]) => p);
    const steam = roots.map((r) => join(r, 'Steam', 'steamapps', 'common', 'Blender', 'blender.exe'));
    return [process.env.HYDROGEN_BLENDER, ...installed, ...steam, ...own, ...onPath(`blender${EXE}`)];
  });

  /** Hydrogen's own copy first: it stays up to date, and an old yt-dlp soon stops working. */
  ytdlp = () => this.find('ytdlp', () => [process.env.HYDROGEN_YTDLP, ...this.ownYtdlp().map((v) => join(this.dir, 'ytdlp', v, `yt-dlp${EXE}`)), ...onPath(`yt-dlp${EXE}`)]);
  private ownYtdlp() { return list(join(this.dir, 'ytdlp')).filter((d) => /^[\d.]+$/.test(d)).sort(newer).reverse(); }

  craftCli = (id: string) => this.find(id, () => {
    const app = this.craft.find((c) => c.id === id)!;
    const file = `${id}-cli${EXE}`;
    const places = [process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs'), process.env.LOCALAPPDATA, process.env.ProgramFiles].filter(Boolean) as string[];
    return [
      ...(process.env.HYDROGEN_CRAFT_DIR ?? '').split(delimiter).filter(Boolean).map((d) => join(d, file)),
      join(this.dir, 'craft', `${id}-${app.version}`, file),
      ...places.flatMap((p) => [join(p, app.name, file), join(p, app.name, 'bin', file), join(p, 'ArtCraft', app.name, file)]),
      join(process.env.LOCALAPPDATA ?? '', 'Storytold', 'craft', 'bin', file),
      ...onPath(file),
    ];
  });

  /** Every craft app found, ready for Claude to use inside one project folder. */
  craftServers(dir: string, ffmpeg: string): CraftServer[] {
    return this.craft.flatMap((c) => {
      const command = this.craftCli(c.id);
      // AniCraft writes video with ffmpeg, and only looks for it on the PATH, where Hydrogen's own copy is not.
      // For .mp4 it insists on libx264, which that copy does not have, so Claude is told to write .webm.
      return command ? [{ id: c.id, command, args: c.args.map((a) => a.replaceAll('{dir}', dir)), ...(c.id === 'anicraft' ? { env: { ANICRAFT_FFMPEG: ffmpeg } } : {}) }] : [];
    });
  }

  // Status

  statuses(): ToolStatus[] {
    const found: [string, string, string | null][] = [
      ['blender', 'Blender', this.blender()],
      ['ytdlp', 'yt-dlp', this.ytdlp()],
      ...this.craft.filter((c) => c.install).map((c) => [c.id, c.name, this.craftCli(c.id)] as [string, string, string | null]),
    ];
    return found.map(([id, name, path]) => {
      const s = this.status.get(id);
      return s && (s.state === 'installing' || (s.state === 'error' && !path)) ? s : { id, name, state: path ? 'ready' : 'missing', detail: '' };
    });
  }

  get ready() { return Boolean(this.blender() && this.craftCli('filmcraft')); }

  private async track(id: string, name: string, work: (p: Progress) => Promise<void>) {
    const set = (state: ToolStatus['state'], detail: string, progress?: number) => { this.status.set(id, { id, name, state, detail, progress }); this.changed(); };
    set('installing', 'Waiting');
    try {
      await work((detail, progress) => set('installing', detail, progress));
      this.status.delete(id);
      this.changed();
    } catch (e) { set('error', (e as Error).message); throw e; }
  }

  // Installing

  private async powershell(script: string, what: string, installed: () => string | null) {
    if (!WIN) throw new Error(`${what} is not installed.`);
    // A module path inherited from PowerShell 7 hides built-in commands from Windows PowerShell.
    const env = agentEnv();
    for (const k of Object.keys(env)) if (k.toLowerCase() === 'psmodulepath') delete env[k];
    const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
      `$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; [Net.ServicePointManager]::SecurityProtocol='Tls12'; ${script}`],
    { timeoutMs: 40 * 60_000, env });
    // An installer can report success after giving up, so the program itself has the last word.
    const said = `${r.stdout}\n${r.stderr}`.trim();
    if (r.code !== 0 || !installed()) throw new Error(`${what} could not be installed: ${said.split(/\r?\n/).slice(-8).join(' ').slice(-700)}`, { cause: said.slice(-12_000) });
  }

  /** Anthropic's own installer. */
  async installClaude() {
    if (this.claude()) return;
    await this.powershell('irm https://claude.ai/install.ps1 | iex', 'Claude Code', this.claude);
  }

  /** Nous Research's own installer. */
  async installHermes() {
    // Its command appears before its parts are complete, so the command alone does not mean that it works.
    const unfinished = join(this.dir, 'hermes-unfinished');
    if (this.hermes() && !existsSync(unfinished)) return;
    if (WIN) writeFileSync(unfinished, '');
    // Only as a file does the installer end with an error when it fails. It is made to be run again.
    const file = join(this.dir, 'install-hermes.ps1').replace(/'/g, "''");
    const install = () => this.powershell(`irm https://hermesagent.com/install.ps1 -OutFile '${file}'; & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File '${file}' -NonInteractive -NoGatewayService -SkipBrowser -SkipComputerUse; exit $LASTEXITCODE`, 'Hermes', this.hermes);
    await install().catch(install);
    rmSync(unfinished, { force: true });
    rmSync(join(this.dir, 'install-hermes.ps1'), { force: true });
  }

  /** Installs Blender, yt-dlp and the craft apps that are missing, except the ones named. Downloads run side by side. */
  async installStudio(except: string[] = []): Promise<{ failed: string[] }> {
    const jobs: Promise<void>[] = [];
    if (!this.blender() && !except.includes('blender')) jobs.push(this.track('blender', 'Blender', (p) => this.installBlender(p)));
    if (!this.ytdlp() && !except.includes('ytdlp')) jobs.push(this.track('ytdlp', 'yt-dlp', (p) => this.installYtdlp(p)));
    for (const c of this.craft) if (c.install && !this.craftCli(c.id) && !except.includes(c.id)) jobs.push(this.track(c.id, c.name, (p) => this.installCraft(c, p)));
    const results = await Promise.allSettled(jobs);
    if (this.craftCli('filmcraft')) await this.installVoices().catch(() => this.installVoices()).catch(() => {}); // A second try, because the download is large. The built-in voice still works without them.
    return { failed: results.flatMap((r) => (r.status === 'rejected' ? [(r.reason as Error).message] : [])) };
  }

  async installVoices() {
    const cli = this.craftCli('filmcraft')!;
    const have = await run(cli, ['exec', 'tts.voices', '--compact'], { timeoutMs: 60_000 });
    if (JSON.parse(have.stdout).package?.installed) return;
    await this.track('filmcraft', 'FilmCraft', async (p) => {
      p('Downloading natural voices');
      const r = await run(cli, ['exec', 'tts.downloadVoices', '{"wait":true}', '--compact'], { timeoutMs: 30 * 60_000 });
      if (r.code !== 0) throw new Error(`The natural voices could not be downloaded. ${(r.stderr || r.stdout).trim().slice(-300)}`.trim());
    }).finally(() => this.status.delete('filmcraft'));
  }

  private async installCraft(c: CraftApp, p: Progress) {
    const target = join(this.dir, 'craft', `${c.id}-${c.version}`);
    await this.unpack(c.url, c.sha256, target, `${c.id}-cli${EXE}`, p);
  }

  /** The newest official release, checked against the checksum Blender publishes beside it. */
  private async installBlender(p: Progress) {
    p('Finding the latest version');
    const text = async (url: string) => {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`blender.org answered ${r.status}.`);
      return r.text();
    };
    const series = [...(await text(BLENDER_SITE)).matchAll(/href="Blender(\d+\.\d+)\/"/g)].map((m) => m[1]).sort(newer).reverse();
    for (const s of series.slice(0, 3)) { // The newest folder can exist before its files do.
      const index = await text(`${BLENDER_SITE}Blender${s}/`);
      const version = [...index.matchAll(/href="blender-(\d+\.\d+\.\d+)-windows-x64\.zip"/g)].map((m) => m[1]).sort(newer).at(-1);
      if (!version) continue;
      const name = `blender-${version}-windows-x64.zip`;
      const sums = await text(`${BLENDER_SITE}Blender${s}/blender-${version}.sha256`);
      const sha = sums.split(/\r?\n/).find((l) => l.trim().endsWith(name))?.trim().split(/\s+/)[0];
      if (!sha) throw new Error('Blender did not publish a checksum for this version.');
      await this.unpack(`${BLENDER_SITE}Blender${s}/${name}`, sha, join(this.dir, 'blender', version), `blender${EXE}`, p);
      return;
    }
    throw new Error('No Blender release for Windows was found.');
  }

  /** The newest official release, checked against the checksums published with it. Does nothing when it is here already. */
  private async installYtdlp(p: Progress = () => {}) {
    p('Finding the latest version');
    const latest = await fetch(`${YTDLP_SITE}/latest`);
    const version = /\/tag\/(\d[\d.]*)$/.exec(latest.url)?.[1];
    if (!latest.ok || !version) throw new Error('The newest yt-dlp could not be found.');
    if (this.ownYtdlp().includes(version)) return;
    const name = 'yt-dlp_win.zip';
    const sums = await fetch(`${YTDLP_SITE}/download/${version}/SHA2-256SUMS`);
    const sha = sums.ok ? (await sums.text()).split(/\r?\n/).find((l) => l.trim().endsWith(` ${name}`))?.trim().split(/\s+/)[0] : null;
    if (!sha) throw new Error('yt-dlp did not publish a checksum for this version.');
    mkdirSync(join(this.dir, 'ytdlp'), { recursive: true });
    await this.unpack(`${YTDLP_SITE}/download/${version}/${name}`, sha, join(this.dir, 'ytdlp', version), 'yt-dlp.exe', p);
    this.cache.delete('ytdlp');
    // The one before stays, because a download may still be running in it.
    for (const old of this.ownYtdlp().slice(2)) rmSync(join(this.dir, 'ytdlp', old), { recursive: true, force: true });
  }

  /**
   * Video sites change all the time, so yt-dlp has to be a recent one. Installs it for those who had Hydrogen before it was a part of it.
   * Never in the way: without it, videos are made without footage.
   */
  async freshYtdlp() {
    if (!WIN || process.env.HYDROGEN_YTDLP || this.status.get('ytdlp')?.state === 'installing') return;
    if (this.ytdlp()) await this.installYtdlp().catch(() => {});
    else await this.track('ytdlp', 'yt-dlp', (p) => this.installYtdlp(p)).catch(() => {});
  }

  /** Downloads, verifies, and only then puts the program in place. */
  async unpack(url: string, sha256: string, target: string, mustHave: string, p: Progress) {
    const temp = `${target}.partial`;
    rmSync(temp, { recursive: true, force: true });
    mkdirSync(temp, { recursive: true });
    try {
      const archive = join(temp, 'download.zip');
      const r = await fetch(url);
      if (!r.ok || !r.body) throw new Error(`The download failed (${r.status}).`);
      const total = Number(r.headers.get('content-length') ?? 0);
      const hash = createHash('sha256');
      let got = 0;
      let shown = 0;
      await pipeline(Readable.fromWeb(r.body as never), new Transform({
        transform(chunk, _enc, cb) {
          hash.update(chunk);
          got += chunk.length;
          if (Date.now() - shown > 300) { shown = Date.now(); p('Downloading', total ? got / total : undefined); }
          cb(null, chunk);
        },
      }), createWriteStream(archive));
      if (hash.digest('hex') !== sha256.toLowerCase()) throw new Error('The download did not match its checksum, so it was thrown away.');
      p('Unpacking');
      const out = join(temp, 'files');
      mkdirSync(out);
      // Windows has shipped this program, which reads zip files, since 2018.
      const x = await run(WIN ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'bsdtar', ['-xf', archive, '-C', out], { timeoutMs: 15 * 60_000 });
      if (x.code !== 0) throw new Error(`The download could not be unpacked: ${x.stderr.slice(-200)}`);
      const inner = existsSync(join(out, mustHave)) ? out : list(out).map((d) => join(out, d)).find((d) => existsSync(join(d, mustHave)));
      if (!inner) throw new Error('The download did not contain the expected program.');
      rmSync(target, { recursive: true, force: true });
      renameSync(inner, target);
    } finally { rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
  }
}
