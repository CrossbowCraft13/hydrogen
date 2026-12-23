import { spawn } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Db } from '../../src/main/db';
import { run } from '../../src/main/proc';

/**
 * The installed app finds a newer installer, downloads it, installs it and comes back, with nobody touching it.
 * HYDROGEN_NEXT is a folder with a newer build, HYDROGEN_EXE the installed app.
 */
const exe = process.env.HYDROGEN_EXE ?? '';
const next = process.env.HYDROGEN_NEXT ?? '';
// The installer starts the new version without this test's environment, so both use the app's real folder.
const home = join(process.env.APPDATA ?? '.', 'Hydrogen');
const asked: string[] = [];
const server = createServer((q, r) => {
  const name = basename(new URL(q.url!, 'http://x').pathname);
  const file = join(next, name);
  asked.push(name);
  if (!name || !existsSync(file)) { r.writeHead(404).end(); return; }
  r.writeHead(200, { 'content-length': statSync(file).size });
  createReadStream(file).pipe(r);
});
const powershell = async (command: string) => (await run('powershell.exe', ['-NoProfile', '-Command', command], {})).stdout.trim();
const installed = () => powershell(`(Get-Item '${exe}').VersionInfo.ProductVersion`);
const saved = (key: string) => { const db = new Db(join(home, 'hydrogen.db')); try { return db.get<string>(key); } finally { db.close(); } };

describe.skipIf(process.platform !== 'win32' || !exe || !next)('the installed app', () => {
  beforeAll(async () => { await new Promise<void>((ok) => { server.listen(0, '127.0.0.1', ok); }); });
  afterAll(async () => { server.close(); await powershell('Get-Process Hydrogen -ErrorAction SilentlyContinue | Stop-Process -Force'); });

  it('updates itself and keeps its data', async () => {
    const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
    mkdirSync(home, { recursive: true });
    const db = new Db(join(home, 'hydrogen.db'));
    db.updateSettings({ onboarded: true, paused: true, about: 'Strange deep sea animals' });
    db.close();
    expect(await installed()).toContain(version);
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    spawn(exe, ['--hidden'], { detached: true, stdio: 'ignore', env: { ...process.env, HYDROGEN_TEST: JSON.stringify({ home, hermesReady: true, updates: url }) } }).unref();
    await expect.poll(() => saved('version'), { timeout: 60_000, interval: 500 }).toBe(version);
    await expect.poll(() => saved('version'), { timeout: 300_000, interval: 2000 }).toBe('99.0.0');
    expect(await installed()).toMatch(/^99\.0\.0/);
    expect(asked).toContain('latest.yml');
    expect(asked.some((n) => /^Hydrogen-Setup-99\.0\.0\.exe$/.test(n))).toBe(true);
    const after = new Db(join(home, 'hydrogen.db'));
    expect(after.settings().about).toBe('Strange deep sea animals');
    expect(after.notices().some((n) => n.title === 'Hydrogen was updated to 99.0.0')).toBe(true);
    after.close();
  }, 420_000);
});
