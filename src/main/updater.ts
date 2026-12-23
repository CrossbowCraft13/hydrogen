import type { UpdateStatus } from '../shared/types';

/** The parts of electron-updater that are used here. */
export interface UpdateSource {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  on(event: string, f: (...a: any[]) => void): unknown;
  checkForUpdates(): Promise<unknown>;
  quitAndInstall(silent?: boolean, runAfter?: boolean): void;
}

export interface UpdaterDeps {
  version: string;
  /** Null where updating is not possible, such as a development copy. */
  source: UpdateSource | null;
  automatic: () => boolean;
  /** True when a restart would interrupt neither the owner nor a video. */
  quiet: () => boolean;
  beforeInstall: () => void;
  changed: () => void;
  now?: () => number;
}

const EVERY = 4 * 3_600_000;

/** Finds new versions on GitHub, downloads them, and installs them when nobody is busy. */
export class Updater {
  private s: UpdateStatus;
  private readonly now: () => number;

  constructor(private readonly d: UpdaterDeps) {
    this.now = d.now ?? Date.now;
    this.s = { version: d.version, phase: d.source ? 'idle' : 'off', next: null, progress: 0, checkedAt: null, message: '' };
    const u = d.source;
    if (!u) return;
    u.autoDownload = true;
    u.on('update-available', (i: { version: string }) => this.set({ phase: 'downloading', next: i.version, progress: 0 }));
    u.on('update-not-available', () => this.set({ phase: 'idle', next: null }));
    u.on('download-progress', (p: { percent: number }) => this.set({ progress: p.percent / 100 }));
    u.on('update-downloaded', (i: { version: string }) => this.set({ phase: 'ready', next: i.version, progress: 1 }));
    u.on('error', (e: Error) => this.set({ phase: 'error', message: plain(e) }));
  }

  status(): UpdateStatus { return this.s; }

  private set(p: Partial<UpdateStatus>) { this.s = { ...this.s, ...p }; this.d.changed(); }

  async check(): Promise<void> {
    if (!this.d.source || ['checking', 'downloading', 'ready'].includes(this.s.phase)) return;
    this.d.source.autoInstallOnAppQuit = this.d.automatic();
    this.set({ phase: 'checking', message: '', checkedAt: this.now() });
    try { await this.d.source.checkForUpdates(); } catch (e) { this.set({ phase: 'error', message: plain(e as Error) }); }
  }

  /** Called every minute. */
  tick() {
    if (!this.d.source || !this.d.automatic()) return;
    if (this.s.phase === 'ready') { if (this.d.quiet()) this.install(); return; }
    if (this.now() - (this.s.checkedAt ?? 0) >= EVERY) void this.check();
  }

  install() {
    if (!this.d.source || this.s.phase !== 'ready') return;
    this.d.beforeInstall();
    this.d.source.quitAndInstall(true, true);
  }
}

function plain(e: Error): string {
  if (/ERR_INTERNET|ERR_NAME|ERR_NETWORK|ERR_CONNECTION|ENOTFOUND|ECONNREFUSED|ETIMEDOUT/i.test(e.message)) return 'GitHub could not be reached.';
  if (/latest\.yml|no published versions|404/i.test(e.message)) return 'The newest release on GitHub has no update files.';
  if (/sha512|checksum/i.test(e.message)) return 'The download was damaged, so it was thrown away.';
  return e.message.split('\n')[0].slice(0, 200);
}
