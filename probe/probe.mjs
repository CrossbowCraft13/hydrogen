import { _electron } from 'playwright';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const ps = (s) => { try { return execFileSync('powershell.exe', ['-NoProfile', '-Command', s], { encoding: 'utf8' }).trim(); } catch (e) { return `ERR ${e.stdout} ${e.stderr}`; } };
const raw = `Add-Type -Namespace H -Name P -MemberDefinition @'
[DllImport("powrprof.dll")] public static extern uint CallNtPowerInformation(int level, IntPtr input, uint inputSize, byte[] output, uint outputSize);
[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);
'@
`;
const read = `$b = New-Object byte[] 4; $r=[H.P]::CallNtPowerInformation(16,[IntPtr]::Zero,0,$b,4); "r=$r state=0x{0:x}" -f [BitConverter]::ToUInt32($b,0)`;
const say = (n) => console.log(`## ${n}\n${ps(raw + read)}\n${ps('powercfg /requests').replace(/\r?\n(\r?\n)+/g, '\n')}\n`);
say('before anything');
for (const [n, f] of [['system', '0x80000001'], ['display', '0x80000002'], ['away', '0x80000041']]) console.log(`control ${n}:`, ps(`${raw}[void][H.P]::SetThreadExecutionState([Convert]::ToUInt32('${f}',16)); ${read}`));
const home = mkdtempSync(join(tmpdir(), 'probe-'));
const dir = join(home, 'videos', 'v1'); mkdirSync(dir, { recursive: true });
cpSync('probe/v.mp4', join(dir, 'final.mp4'));
const db = new DatabaseSync(join(home, 'hydrogen.db'));
db.exec('CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);CREATE TABLE videos (id TEXT PRIMARY KEY, status TEXT NOT NULL, created_at INTEGER NOT NULL, data TEXT NOT NULL);');
db.prepare('INSERT INTO kv VALUES (?,?)').run('settings', JSON.stringify({ onboarded: true, about: 'The deep sea and its animals', powerControl: true, wizardStep: 9, skin: process.env.SKIN ?? 'aurora', glass: true, liveBackground: true }));
const now = Date.now();
db.prepare('INSERT INTO videos VALUES (?,?,?,?)').run('v1', 'published', now, JSON.stringify({ id: 'v1', status: 'published', createdAt: now, updatedAt: now, publishedAt: now - 3600e3, publishAt: null, title: 'A squid made of glass', format: 'short', dir, youtubeId: 'x', reviewed: [], attempts: 0, error: null, brief: { title: 'x', format: 'short', hook: '', premise: '', beats: [], style: '', targetSeconds: 50, whyItShouldWork: '' }, critique: { score: 6, strengths: [], improvements: [], basis: 'frames' }, details: null, uploadUrl: null }));
db.close();
const app = await _electron.launch({ args: ['.'], env: { ...process.env, HYDROGEN_TEST: JSON.stringify({ home, hermesReady: true, power: true }) } });
const page = await app.firstWindow();
await page.waitForSelector('.showcase video', { timeout: 30000 });
for (const [w, h] of [[1613, 915], [1024, 768], [1280, 1000]]) {
  await app.evaluate(({ BrowserWindow }, [w, h]) => { const x = BrowserWindow.getAllWindows()[0]; x.setBounds({ x: 0, y: 0, width: w, height: h }); x.focus(); }, [w, h]);
  await page.waitForTimeout(6000);
  console.log(await page.evaluate(() => { const v = document.querySelector('.showcase video'), b = v.getBoundingClientRect(); return `${innerWidth}x${innerHeight} dpr ${devicePixelRatio} share ${(b.width * b.height / innerWidth / innerHeight).toFixed(3)} playing ${!v.paused} ${v.currentTime} ${document.visibilityState}`; }));
  say(`dashboard ${w}x${h}`);
}
console.log('idle', await app.evaluate(({ powerMonitor }) => powerMonitor.getSystemIdleTime()));
console.log('power', JSON.stringify(await page.evaluate(async () => { const s = await window.hydrogen.state(); return { power: s.power, engine: s.engine }; })));
await app.close();
say('after');
