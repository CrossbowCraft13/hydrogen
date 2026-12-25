import { spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { constants, getPriority, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { describe, expect, it } from 'vitest';
import { run } from '../../src/main/proc';
import { blenderArgs } from '../../src/main/studio/mcp';
import { processors, windowsNative } from '../../src/main/windows';
import { real } from './find';

it.skipIf(!real.blender)('Blender rests between frames in the low gear, and stops resting when it ends', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hydrogen-rest-'));
  const gear = join(dir, 'gear');
  copyFileSync('resources/hydrogen_kit.py', join(dir, 'hydrogen_kit.py'));
  // The work of a frame is a fixed half second, so that the measure does not depend on the computer.
  writeFileSync(join(dir, 's.py'), `import hydrogen_kit as hk, bpy, time
hk.setup(seconds=1, fps=4, engine='cycles', samples=1, scale=.05)
hk.camera(at=(0, -9, 3), look=(0, 0, 1))
begun, spans = [], []
bpy.app.handlers.render_pre.append(lambda *_: (begun.append(time.time()), time.sleep(.5)))
bpy.app.handlers.render_post.insert(0, lambda *_: spans.append(time.time() - begun[-1]))
def take(gear):
    begun.clear(); spans.clear()
    open('gear', 'w').write(gear)
    hk.render('clip.mp4')
    print('SHARE', gear, round(sum(spans) / (begun[-1] + spans[-1] - begun[0]), 2))
    return spans
take('low'); take('normal')
hk._began = time.time() - 100
import threading
threading.Timer(1, lambda: open('gear', 'w').write('full')).start()
open('gear', 'w').write('low')
t = time.time(); hk._frame_ends(); print('WOKE', round(time.time() - t, 1))
`);
  const r = await run(real.blender!, blenderArgs(dir, join(dir, 's.py')), { cwd: dir, env: { ...process.env, HYDROGEN_FORMAT: 'video', HYDROGEN_GPU: '1', HYDROGEN_GEAR: gear, HYDROGEN_RENDERS: '2' }, timeoutMs: 120_000 });
  const share = (g: string) => Number(new RegExp(`SHARE ${g} (\\S+)`).exec(r.stdout)?.[1]);
  console.log(r.stdout.match(/(SHARE|WOKE).*/g));
  expect(share('normal'), r.stdout + r.stderr).toBeGreaterThan(.8);
  // A third, and a little more because nothing follows the last frame.
  expect(share('low')).toBeGreaterThan(.3);
  expect(share('low')).toBeLessThan(.5);
  expect(Number(/WOKE (\S+)/.exec(r.stdout)?.[1])).toBeLessThan(3);
});

/** Windows that a test can open and change, in a process of their own. */
const FORMS = `Add-Type -AssemblyName System.Windows.Forms
$own = New-Object Windows.Forms.Form -Property @{ Text = 'own'; Width = 500; Height = 400; StartPosition = 'Manual'; Left = 50; Top = 50 }
$own.Show(); $other = $null
[Console]::WriteLine("own $($own.Handle)")
while ($line = [Console]::In.ReadLine()) {
  if ($other) { $other.Close(); $other = $null }
  $screen = [Windows.Forms.Screen]::PrimaryScreen.Bounds
  if ($line -eq 'windowed') { $other = New-Object Windows.Forms.Form -Property @{ Width = 700; Height = 500 } }
  if ($line -eq 'maximized') { $other = New-Object Windows.Forms.Form -Property @{ WindowState = 'Maximized' } }
  if ($line -eq 'fullscreen' -or $line -eq 'behind' -or $line -eq 'overlay') { $other = New-Object Windows.Forms.Form -Property @{ FormBorderStyle = 'None'; StartPosition = 'Manual'; Bounds = $screen } }
  if ($line -eq 'overlay') { $other.Opacity = .5 }
  if ($other) { $other.Show(); $other.TopMost = $true; $other.TopMost = $false }
  if ($line -eq 'behind') { $own.TopMost = $true }
  for ($i = 0; $i -lt 10; $i++) { [Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 30 }
  [Console]::WriteLine("done $line")
}`;

describe.skipIf(process.platform !== 'win32')('power priority on Windows', () => {
  it('reaches what is running already, and everything that starts', async () => {
    const native = await windowsNative();
    // It starts another one after a while, as Claude Code starts Blender.
    const child = spawn(process.execPath, ['-e', "setTimeout(() => { const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']); console.log(c.pid); }, 300); setInterval(() => {}, 1000)"]);
    try {
      native.limiter.add(child.pid!);
      const inner = Number(await new Promise<string>((r) => child.stdout.once('data', (d) => r(String(d)))));
      const every = Array.from({ length: (await import('node:os')).cpus().length }, (_, i) => 1n << BigInt(i)).reduce((a, b) => a | b);
      const { PRIORITY_LOW: low, PRIORITY_BELOW_NORMAL: below, PRIORITY_NORMAL: normal } = constants.priority;
      for (const [gear, priority] of [['low', low], ['normal', below], ['full', normal], ['low', low]] as const) {
        native.limiter.apply(gear);
        expect([getPriority(child.pid!), getPriority(inner)], gear).toEqual([priority, priority]);
        const masks = await run('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${child.pid},${inner}).ProcessorAffinity`], { timeoutMs: 60_000 });
        const wanted = String(processors(every, gear));
        expect(masks.stdout.trim().split(/\s+/), gear).toEqual([wanted, wanted]);
      }
      process.kill(inner);
    } finally { child.kill(); }
  });

  it('knows a fullscreen app from one that is only large or in front', async () => {
    const native = await windowsNative();
    const forms = spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', FORMS]);
    let log = '';
    forms.stderr.on('data', (d) => { log += d; });
    const lines = createInterface({ input: forms.stdout })[Symbol.asyncIterator]();
    try {
      const own = Buffer.alloc(8);
      const first = (await lines.next()).value as string | undefined;
      expect(first, log).toMatch(/^own \d+$/);
      own.writeBigUInt64LE(BigInt(first!.slice(4)));
      const seen: Record<string, boolean> = { alone: native.covered(own) };
      for (const how of ['windowed', 'maximized', 'overlay', 'fullscreen', 'none', 'behind']) {
        forms.stdin.write(`${how}\n`);
        expect((await lines.next()).value, log).toBe(`done ${how}`);
        seen[how] = native.covered(own);
      }
      expect(seen).toEqual({ alone: false, windowed: false, maximized: false, overlay: false, fullscreen: true, none: false, behind: false });
    } finally { forms.kill(); }
  });

  it('asks for the screen and the controllers without trouble', async () => {
    const native = await windowsNative();
    expect(typeof native.watching()).toBe('boolean');
    expect(native.controllers().split(',')).toHaveLength(4);
  });
});
