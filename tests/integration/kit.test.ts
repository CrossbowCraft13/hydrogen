import { copyFileSync, cpSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { offers } from '../../src/main/keep';
import { run } from '../../src/main/proc';
import { blenderArgs } from '../../src/main/studio/mcp';
import { probe } from '../../src/main/studio/media';
import { real } from './find';

/** Every helper that Claude is told about, in the installed Blender. The library must work in each version. */
const script = `import hydrogen_kit as hk, bpy
hk.setup(seconds=1, fps=24, engine='cycles', samples=1, scale=.25)
bpy.context.scene.cycles.max_bounces = 0
hk.look(contrast='Medium High Contrast')
hk.world('#101830', '#304878')
m = hk.material('#ff8844', roughness=.3, metallic=.5, glow=.4)
for i, kind in enumerate(('cube', 'sphere', 'cylinder', 'cone', 'torus', 'plane', 'monkey')):
    o = hk.add(kind, at=(i * 2 - 6, 0, 1), color='#66ccff', bevel=.05 if kind == 'cube' else 0, mat=m if i % 2 else None)
    if i == 0: hk.appear(o, 0)
    if i == 1: hk.wiggle(o)
    if i == 2: hk.vanish(o, .5)
    if i == 3: hk.key(o, 'location', {0: (0, 0, 1), 1: (0, 0, 2)}, ease='bounce')
hk.title('Hello', at=(0, 0, 3))
hk.lights()
hk.camera(at=(0, -14, 3), look=(0, 0, 1), to=(2, -12, 3), blur=2.8)
hk.still('still.png', .5)
hk.picture('still.png', at=(0, 2, 3))
hk.render('clip.mp4')
t = hk.Track(2)
for i, k in enumerate(('kick', 'snare', 'hat', 'whoosh', 'pop', 'riser')):
    t.put(hk.hit(k), i * .3)
t.put(hk.tone(440, .5), 0); t.echo(); t.save('fx.wav')
hk.music('music.wav', 4)
print('BLENDER', bpy.app.version_string, 'ALL DONE')
`;

it.skipIf(!real.blender || !real.ffmpeg)('every helper works in this Blender', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hydrogen-kit-'));
  copyFileSync('resources/hydrogen_kit.py', join(dir, 'hydrogen_kit.py'));
  writeFileSync(join(dir, 's.py'), script);
  const r = await run(real.blender!, blenderArgs(dir, join(dir, 's.py')), { cwd: dir, env: { ...process.env, HYDROGEN_FORMAT: 'video', HYDROGEN_GPU: '0' }, timeoutMs: 170_000 });
  expect(r.stdout, r.stderr.slice(-2000)).toContain('ALL DONE');
  console.log(/BLENDER .*/.exec(r.stdout)?.[0]);
  for (const f of ['still.png', 'fx.wav', 'music.wav']) expect(statSync(join(dir, f)).size).toBeGreaterThan(1000);
  const p = await probe({ ffmpeg: real.ffmpeg!, ffprobe: real.ffprobe! }, join(dir, 'clip.mp4'));
  expect(p.video).toBeTruthy();
  expect(p.seconds).toBeCloseTo(1, 0);
});

it.skipIf(!real.blender)('what one video keeps, the next one can use', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hydrogen-keep-'));
  copyFileSync('resources/hydrogen_kit.py', join(dir, 'hydrogen_kit.py'));
  writeFileSync(join(dir, 'one.py'), `import hydrogen_kit as hk, bpy
hk.setup(seconds=1, fps=24, engine='cycles', samples=1, scale=.1)
body = hk.add('cube', at=(0, 0, 1), color='#ff8844')
head = hk.add('sphere', at=(0, 0, 2.5), color='#66ccff')
head.parent = body
hk.key(body, 'rotation_euler', {0: (0, 0, 0), 1: (0, 0, 2)})
hk.keep('robo-cat', [body], 'A cat robot, 3 m tall, facing -Y.')
print('KEPT', len(bpy.context.scene.objects))
`);
  const go = (f: string) => run(real.blender!, blenderArgs(dir, join(dir, f)), { cwd: dir, env: { ...process.env, HYDROGEN_FORMAT: 'video', HYDROGEN_GPU: '0' }, timeoutMs: 170_000 });
  const one = await go('one.py');
  expect(one.stdout, one.stderr.slice(-2000)).toContain('KEPT');
  expect(offers(dir)).toMatchObject([{ id: 'robo-cat', about: 'A cat robot, 3 m tall, facing -Y.', files: ['about.txt', 'robo-cat.blend'] }]);
  cpSync(join(dir, 'keep'), join(dir, 'kept'), { recursive: true });
  writeFileSync(join(dir, 'two.py'), `import hydrogen_kit as hk, bpy
hk.setup(seconds=1, fps=24, engine='cycles', samples=1, scale=.1)
a = hk.use('robo-cat', at=(5, 0, 0), size=2)
b = hk.use('robo-cat', at=(-5, 0, 0))
bpy.context.view_layer.update()
body = a.children[0]
print('USED', len(a.children), len(body.children), [round(x, 1) for x in body.children[0].matrix_world.translation], body.active_material.name, bool(body.animation_data and body.animation_data.action), len(b.children), 'OK')
`);
  const two = await go('two.py');
  expect(two.stdout, two.stderr.slice(-2000)).toMatch(/USED 1 1 \[5\.0, 0\.0, 7\.0\] \S+.* True 1 OK/);
});

it.skipIf(!real.blender)('whole scenes take turns, stills do not, and models reach the other scenes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hydrogen-turns-'));
  copyFileSync('resources/hydrogen_kit.py', join(dir, 'hydrogen_kit.py'));
  const begin = `import hydrogen_kit as hk, bpy, time
hk.setup(seconds=.25, fps=8, engine='cycles', samples=1, scale=.1)
hk.camera(at=(0, -9, 3))
`;
  // The render itself is timed from inside, so waiting is not part of it.
  const render = (n: number) => `${begin}
bpy.app.handlers.render_init.append(lambda *a: print('FROM', time.time(), flush=True))
bpy.app.handlers.render_post.append(lambda *a: time.sleep(.6))
bpy.app.handlers.render_complete.append(lambda *a: print('TO', time.time(), flush=True))
hk.render('clip${n}.mp4')
`;
  const env = { ...process.env, TMPDIR: dir, TEMP: dir, TMP: dir, HYDROGEN_FORMAT: 'video', HYDROGEN_GPU: '0', HYDROGEN_RENDERS: '1' };
  const go = async (name: string, script: string) => { writeFileSync(join(dir, name), script); const r = await run(real.blender!, blenderArgs(dir, join(dir, name)), { cwd: dir, env, timeoutMs: 170_000 }); expect(r.code, r.stderr.slice(-1500)).toBe(0); return r.stdout; };
  const [a, b] = await Promise.all([1, 2].map((n) => go(`r${n}.py`, render(n))));
  const [x, y] = [a, b].map((t) => [Number(/FROM ([\d.]+)/.exec(t)![1]), Number(/TO ([\d.]+)/.exec(t)![1])]).sort((p, q) => p[0] - q[0]);
  expect(y[0]).toBeGreaterThanOrEqual(x[1]);
  expect(a + b).toContain('hydrogen_kit: waiting for a turn to render');

  // The only place is taken now, by this process of Blender itself.
  expect(await go('still.py', `${begin}
turn = hk._turn()
hk.still('still.png')
ball = hk.add('sphere', name='Ball')
hk.share('ball', [ball], 'A ball, 2 m wide.')
print('STILL DONE')
`)).toContain('STILL DONE');
  expect(statSync(join(dir, 'models', 'ball', 'ball.blend')).size).toBeGreaterThan(1000);
  expect(await go('use.py', `${begin}
b = hk.use('ball', at=(1, 0, 0))
print('CHILDREN', [c.name for c in b.children])
`)).toContain("CHILDREN ['Ball']");
});
