import { copyFileSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { govern, killTree, processorTime, run, start, type Watch } from '../../src/main/proc';
import { makeTools, type Job } from '../../src/main/studio/mcp';
import { beat, FrameCounter, frameIn, Notes, readPulse } from '../../src/main/studio/notes';
import { real } from '../integration/find';

const node = (code: string, watch: Watch) => run(process.execPath, ['-e', code], { watch, timeoutMs: 60_000 });
const after = (ms: number, more: Partial<Watch> = {}): Watch => ({ everyMs: 100, processor: () => false, look: (s) => (s.quiet >= ms ? 'stuck' : null), ...more });
afterEach(() => govern({ pace: () => 1 }));

describe('a program that gets nowhere', () => {
  it('is ended long before its time is up, and one that says something goes on', async () => {
    const from = Date.now();
    expect((await node('setInterval(() => {}, 1000)', after(600))).stalled).toBeTruthy();
    expect(Date.now() - from).toBeLessThan(5000);
    expect((await node('let n = 0; const t = setInterval(() => { console.log(n); if (++n > 12) clearInterval(t); }, 100)', after(900))).stalled).toBe(null);
  });

  it('is not saved by lines that say nothing new', async () => {
    const same = "setInterval(() => console.log('still here'), 50)";
    expect((await node(same, after(600, { news: (l) => l.startsWith('frame') }))).stalled).toBeTruthy();
  });

  it('gets three times as long in the low gear', async () => {
    govern({ pace: () => .2 });
    const from = Date.now();
    await node('setInterval(() => {}, 1000)', after(500));
    expect(Date.now() - from).toBeGreaterThanOrEqual(1400);
  });

  it('is told from one that works without a word', async () => {
    const watch = (): Watch => ({ everyMs: 1500, look: (s) => (s.idle >= 3000 || s.quiet >= 12_000 ? 'stuck' : null) });
    const [asleep, busy] = await Promise.all([node('setInterval(() => {}, 1000)', watch()), node('for (;;);', watch())]);
    expect(asleep.stalled).toMatchObject({ busy: false });
    expect(busy.stalled).toMatchObject({ busy: true });
  });

  it('counts the processor time of what it started, too', async () => {
    const parent = start(process.execPath, ['-e', "require('child_process').spawn(process.execPath, ['-e', 'for (;;);']); setInterval(() => {}, 1000)"]);
    try {
      await new Promise((r) => setTimeout(r, 5000));
      expect(await processorTime(parent.pid!)).toBeGreaterThan(1);
    } finally { killTree(parent); }
    expect(await processorTime(2 ** 30)).toBe(null);
  });

  it('cannot hold on through something it left behind', async () => {
    const from = Date.now();
    // The one that stays has the output of the one that ended.
    const r = await run(process.execPath, ['-e', "require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 25000)'], { stdio: 'inherit', detached: true }).unref(); console.log('done')"]);
    expect(r).toMatchObject({ code: 0, stdout: 'done\n' });
    expect(Date.now() - from).toBeLessThan(20_000);
  });
});

describe('what the tools report', () => {
  it('reads the frames of old and new Blenders', () => {
    expect(['Fra:12 Mem:8M | Rendering 1 / 64', 'Append frame 7', '00:03.003  render           | Video append frame 41', "00:01.083  render           | Saved: '/a.png'", 'frame 3 is dark'].map(frameIn)).toEqual(['12', '7', '41', null, null]);
    const dir = mkdtempSync(join(tmpdir(), 'hydrogen-frames-'));
    const notes = new Notes(dir);
    const c = new FrameCounter(notes, 's.py');
    for (const l of ['hydrogen_kit: CYCLES on CPU, 1920x1080, 90 frames', 'hydrogen_kit: rendering 45 frames', '00:01.1  render  | Video append frame 1', '00:01.2  render  | Video append frame 3']) c.read(l);
    expect(notes.now.renders['s.py']).toEqual({ done: 2, total: 45 });
  });

  it('gives a sign of life', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hydrogen-pulse-'));
    expect(readPulse(dir, 'one')).toBe(null);
    beat(dir, 'one', 'rendering');
    expect(readPulse(dir, 'one')).toMatchObject({ doing: 'rendering' });
  });
});

const jobIn = (dir: string, more: Partial<Job> = {}): Job => ({ dir, format: 'video', targetSeconds: 6, blender: null, filmcraft: null, media: { ffmpeg: real.ffmpeg!, ffprobe: real.ffprobe! }, encoders: ['libx264'], gpu: false, ...more });

it.skipIf(!real.ffmpeg)('ffmpeg is ended when an input has no end', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hydrogen-endless-'));
  const ffmpeg = makeTools(jobIn(dir), { everyMs: 200 }).find((t) => t.name === 'ffmpeg')!;
  await expect(ffmpeg.run({ args: ['-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono', '-c:a', 'pcm_u8', 'out.wav'] }, () => {})).rejects.toThrow(/^Gave up on ffmpeg: it had written .* would never have ended/);
  expect(existsSync(join(dir, 'out.wav'))).toBe(true);
});

describe.skipIf(!real.blender)('Blender', () => {
  const blender = (script: string, patience: Parameters<typeof makeTools>[1], args: object = {}) => {
    const dir = mkdtempSync(join(tmpdir(), 'hydrogen-stall-'));
    copyFileSync('resources/hydrogen_kit.py', join(dir, 'hydrogen_kit.py'));
    writeFileSync(join(dir, 's.py'), script);
    const said: string[] = [];
    const tool = makeTools(jobIn(dir, { blender: real.blender }), { everyMs: 1000, ...patience }).find((t) => t.name === 'blender')!;
    const go = () => tool.run({ script: 's.py', ...args }, (t, doing) => { if (doing) said.push(doing); }).then((c) => (c[0] as { text: string }).text, (e: Error) => e.message);
    return { go, said };
  };

  it('is ended when a script says nothing for long, with a hint at what to do instead', async () => {
    const { go } = blender("print('reading')\nwhile True: pass\n", { script: 15_000 });
    const first = await go();
    expect(first).toMatch(/^Gave up on s\.py: it worked for/);
    expect(first).toContain('hk.pixels');
    expect(first).toContain('reading');
    expect(await go()).toContain('This was time 2');
  });

  it('goes on while a script says how far it is', async () => {
    const { go } = blender("import time\nfor i in range(20):\n    print('part', i)\n    time.sleep(1)\nprint('THE END')\n", { script: 12_000 });
    expect(await go()).toContain('THE END');
  });

  it('is ended early when a scene cannot be done in time, and not when it can', async () => {
    const scene = `import hydrogen_kit as hk, bpy, time
hk.setup(seconds=100, fps=10, engine='cycles', samples=1, scale=.05)
hk.camera(at=(0, -9, 3))
bpy.app.handlers.render_post.append(lambda *a: time.sleep(.4))
bpy.context.scene.frame_step = STEP
hk.render('clip.mp4')
`;
    const slow = blender(scene.replace('STEP', '1'), { forecast: 3000 }, { timeout_minutes: 1 });
    expect(await slow.go()).toMatch(/^Gave up on s\.py: after .* it has \d+ of 1000 frames, and at this pace/);
    const fine = blender(scene.replace('STEP', '100'), { forecast: 1000 }, { timeout_minutes: 1 });
    expect(await fine.go()).toContain('Finished.');
    expect(fine.said).toEqual(expect.arrayContaining(['working', 'rendering']));
  });
});
