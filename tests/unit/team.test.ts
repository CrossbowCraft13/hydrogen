import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProduceOptions } from '../../src/main/agents/claude';
import { appList } from '../../src/main/agents/apps';
import { DownError, LimitError, StalledError } from '../../src/main/agents/errors';
import { Db } from '../../src/main/db';
import { Maker, patienceFor } from '../../src/main/maker';
import { CLAUDE_ROUTE } from '../../src/main/providers/router';
import type { Video } from '../../src/shared/types';
import { real } from '../integration/find';

const root = mkdtempSync(join(tmpdir(), 'hydrogen-team-'));
const [whole, scene, thumb, line, mix] = ['whole.mp4', 'scene.mp4', 'thumb.png', 'line.wav', 'mix.wav'].map((f) => join(root, f));
const NAMES = ['deep-water', 'the-light', 'the-end'];
/** One model for two scenes and the thumbnail, two spoken lines. */
const plan = (seconds = 4) => ({
  scenes: NAMES.map((id, n) => ({ id, name: id.replace('-', ' '), seconds, task: 'Something moves slowly through the picture.', uses: n ? ['fish'] : [], ...(n === 1 ? { app: 'effectcraft' } : {}) })),
  lines: [{ scene: 'the-light', at: 1, text: 'There it is.' }, { scene: 'deep-water', at: .5, text: 'It is dark.' }],
  models: [{ id: 'fish', name: 'Glass fish', task: 'A fish made of glass, half a meter long.' }],
  sound: 'Slow and deep, with a swell at the light.', thumbnail: { task: 'The fish in front of the light.', uses: ['fish'] },
});
const PIECES = ['voice', 'fish', ...NAMES, 'sound', 'thumbnail'];

beforeAll(() => {
  const ff = (...a: string[]) => execFileSync(real.ffmpeg!, ['-y', '-v', 'error', ...a]);
  ff('-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=24:d=12', '-f', 'lavfi', '-i', 'sine=f=330:d=12', '-af', 'volume=2', '-preset', 'ultrafast', '-shortest', whole);
  ff('-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=24:d=4', '-preset', 'ultrafast', scene);
  ff('-f', 'lavfi', '-i', 'testsrc2=s=1280x720', '-frames:v', '1', thumb);
  ff('-f', 'lavfi', '-i', 'sine=f=330:d=2', line);
  ff('-f', 'lavfi', '-i', 'sine=f=330:d=12', mix);
});

let db: Db;
let v: Video;
let calls: { who: string; o: ProduceOptions }[];
let act: (who: string, o: ProduceOptions, n: number) => Promise<void> | void;
let team: number;
let tight: boolean;
let said: string[];
let inspection: object;
let atOnce: { now: number; most: number };
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const who = (o: ProduceOptions) => o.job.part ?? (/^You are the supervisor of a team that makes this/.test(o.prompt) || o.prompt.startsWith('plan.json') ? 'plan' : /^# Reports from your team/m.test(o.prompt) ? 'look'
  : /^These pieces came back/m.test(o.prompt) ? 'rejoin' : /revise it once/.test(o.prompt) ? 'revise' : /^Hermes, who runs/m.test(o.prompt) ? 'fix' : /asks for this change/.test(o.prompt) ? 'change' : 'join');

function maker() {
  return new Maker({
    db, router: { pick: () => CLAUDE_ROUTE, nextFree: () => 0, explain: (_r, e) => e }, team: () => team, tight: () => tight, renders: 3, cores: 12, say: (t) => { said.push(t); }, changed: () => {}, frames: async () => 'F1: A fish.',
    studio: async () => ({ blender: 'b', filmcraft: 'f', media: { ffmpeg: real.ffmpeg!, ffprobe: real.ffprobe! }, encoders: ['libx264'], gpu: false, craft: () => ['soundcraft', 'effectcraft'].map((id) => ({ id, command: 'x', args: [] })) }),
    background: () => ({ well: [], badly: [], look: null, kept: [] }), ask: async (_p, schema) => schema.parse(inspection),
    claude: { produce: async (o) => {
      const w = who(o);
      calls.push({ who: w, o });
      if (!o.sessionId) o.onSession(`s-${w}-${calls.length}`);
      atOnce.most = Math.max(atOnce.most, ++atOnce.now);
      try { await wait(20); await act(w, o, calls.filter((c) => c.who === w).length); } finally { atOnce.now--; }
      return `Report of ${w}.`;
    } },
  });
}
const review = (o: ProduceOptions, back: Record<string, string> = {}) => writeFileSync(join(o.job.dir, 'review.json'), JSON.stringify({ back: Object.entries(back).map(([id, why]) => ({ id, why })) }));
const normal = (w: string, o: ProduceOptions) => {
  const { dir } = o.job;
  const at = (f: string) => join(dir, o.folder!, f);
  if (w === 'plan') { writeFileSync(join(dir, 'plan.json'), JSON.stringify(plan())); writeFileSync(join(dir, 'style.py'), ''); return; }
  if (w === 'look') return review(o);
  switch (o.job.role) {
    case 'voice': copyFileSync(line, at('01.wav')); return copyFileSync(line, at('02.wav'));
    case 'model': writeFileSync(at('fish.blend'), 'x'); return writeFileSync(at('about.txt'), 'A glass fish.');
    case 'scene': return copyFileSync(scene, at('scene.mp4'));
    case 'sound': return copyFileSync(mix, at('mix.wav'));
    case 'thumbnail': return copyFileSync(thumb, at('thumbnail.png'));
  }
  copyFileSync(whole, join(dir, 'final.mp4'));
  if (!existsSync(join(dir, 'thumbnail.png'))) copyFileSync(thumb, join(dir, 'thumbnail.png'));
};
const run = (signal = new AbortController().signal) => maker().make(v, signal);
const names = () => calls.map((c) => c.who);

beforeEach(() => {
  const dir = mkdtempSync(join(root, 'v-'));
  db = new Db(join(dir, 'h.db'));
  v = {
    id: 'v1', status: 'producing', format: 'video', title: 'Fish', dir: join(dir, 'video'), sessionId: null, feedback: null, youtubeId: null, uploadUrl: null, publishAt: null, publishedAt: null, details: null, critique: null,
    brief: { title: 'Fish', format: 'video', hook: 'A light', premise: 'A fish finds a light', beats: ['a', 'b', 'c'], style: 'dark', targetSeconds: 12, whyItShouldWork: '' }, reviewed: [], attempts: 0, error: null, createdAt: 1, updatedAt: 1,
    making: { step: 'plan', pieces: [], inspection: null },
  };
  mkdirSync(v.dir);
  db.saveVideo(v);
  calls = [];
  atOnce = { now: 0, most: 0 };
  team = 8;
  tight = false;
  said = [];
  inspection = { verdict: 'publish', note: 'Good.', problems: [] };
  act = normal;
});

const states = () => Object.fromEntries(v.making!.pieces.map((p) => [p.id, p.state]));
const call = (name: string, n = 0) => calls.filter((c) => c.who === name)[n]?.o;
const log = () => db.activityOf('v1').map((a) => a.text);

describe('a supervisor with specialists', () => {
  it('plans alone, makes everything side by side, and puts it together', async () => {
    await run();
    expect(names()[0]).toBe('plan');
    // Everything that needs nothing starts at once. The rest follows as soon as it can.
    expect(names().slice(1, 4)).toEqual(['voice', 'fish', 'deep-water']);
    expect(names().filter((n) => PIECES.includes(n)).sort()).toEqual([...PIECES].sort());
    expect(names().slice(-2)).toEqual(['join', 'revise']);
    expect(atOnce.most).toBeGreaterThanOrEqual(4);
    expect(v.making).toMatchObject({ step: 'done', inspection: { verdict: 'publish' } });
    expect(new Set(Object.values(states()))).toEqual(new Set(['done']));
    expect(said.some((t) => /^Claude is directing \d specialists$/.test(t))).toBe(true);
    // The supervisor stays in one conversation. Everyone else has their own.
    expect(calls.filter((c) => !c.o.job.part).slice(1).every((c) => c.o.sessionId === 's-plan-1')).toBe(true);
    expect(calls.filter((c) => c.o.job.part).every((c) => c.o.sessionId === null)).toBe(true);
  });

  it('adds nobody while memory is short, and still finishes', async () => {
    tight = true;
    await run();
    expect(atOnce.most).toBeLessThanOrEqual(2); // One specialist, and the supervisor who looks.
    expect(new Set(Object.values(states()))).toEqual(new Set(['done']));
  });

  it('gives each specialist only its own job, folder and tools', async () => {
    await run();
    expect(call('deep-water')).toMatchObject({ folder: 'scenes/deep-water', job: { part: 'deep-water', role: 'scene', threads: 3, renders: 3 } });
    expect(call('deep-water').prompt).toContain('scenes/deep-water/scene.mp4: 1920x1080');
    expect(call('deep-water').prompt).toContain('- 0.5s: "It is dark."');
    expect(call('deep-water').prompt).not.toContain('There it is.');
    expect(call('the-light').prompt).toContain('The scene before yours, by someone else: deep water.');
    expect(call('the-light').prompt).toContain('- models/fish: Glass fish. Report of fish.');
    expect(call('voice')).toMatchObject({ folder: 'voice', via: { model: 'sonnet' }, craft: [] });
    expect(call('voice').prompt).toContain('- voice/01.wav, starts at 0.5s, at most 4.5 seconds long: "It is dark."');
    expect(call('sound').craft.map((c) => c.id)).toEqual(['soundcraft']);
    expect(call('sound').prompt).toContain('- 5.0s: "There it is."');
    expect(call('plan').craft).toHaveLength(2);
    expect(JSON.parse(readFileSync(join(v.dir, 'voice', 'lines.json'), 'utf8'))).toMatchObject([{ file: 'voice/01.wav', start: .5, scene: 'deep-water' }, { file: 'voice/02.wav', start: 5 }]);
    expect(call('join').prompt).toContain('sound/mix.wav is complete, with narration and music');
    expect(existsSync(join(v.dir, 'keep', 'fish', 'about.txt'))).toBe(true); // Offered to Hermes for later videos.
  });

  it('makes each scene in the program that was chosen for it', async () => {
    await run();
    expect(v.making!.pieces.filter((p) => p.role === 'scene').map((p) => p.app)).toEqual(['blender', 'effectcraft', 'blender']);
    expect(call('plan').prompt).toContain('"app": "blender | effectcraft"');
    expect(call('the-light').prompt).toContain('This scene is made in EffectCraft.');
    expect(call('deep-water').prompt).toContain('Make the picture in Blender without words');
    for (const id of NAMES) expect(call(id).craft.map((c) => c.id)).toEqual(['effectcraft']);
    // Whoever has an app is told how to work with it, and nobody reads about the others.
    expect(call('the-light').prompt).toContain('renderQueue.render');
    expect(call('the-light').prompt).not.toContain('bounce_mix');
    expect(call('sound').prompt).toContain('bounce_mix');
    expect(call('voice').prompt).not.toContain('The ArtCraft apps');
  });

  it('has AniCraft write a file that the ffmpeg here can make', () => {
    const text = appList(['AniCraft'], '/videos/one');
    expect(text).toContain('file.export_video {path: "full path.webm"}');
    expect(text).not.toMatch(/export_video {path: "[^"]*\.mp4"/);
  });

  it('asks once about a plan that makes everything in Blender, and takes the answer', async () => {
    const blender = { ...plan(), scenes: plan().scenes.map((s) => ({ ...s, app: 'blender' })) };
    act = (w, o, n) => { normal(w, o); if (w === 'plan') writeFileSync(join(o.job.dir, 'plan.json'), JSON.stringify(n === 1 ? blender : plan())); };
    await run();
    expect(names().slice(0, 3)).toEqual(['plan', 'plan', 'voice']);
    expect(calls[1].o.prompt).toContain('every scene is planned in Blender');
    expect(v.making!.pieces.find((p) => p.id === 'the-light')!.app).toBe('effectcraft');
  });

  it('keeps an all Blender plan when the supervisor stands by it', async () => {
    const blender = { ...plan(), scenes: plan().scenes.map((s) => ({ ...s, app: 'blender' })) };
    act = (w, o) => { normal(w, o); if (w === 'plan') writeFileSync(join(o.job.dir, 'plan.json'), JSON.stringify(blender)); };
    await run();
    expect(names().filter((n) => n === 'plan')).toHaveLength(2);
    expect(v.making).toMatchObject({ step: 'done' });
    expect(new Set(Object.values(states()))).toEqual(new Set(['done']));
  });

  it('never runs more at once than allowed, with the supervisor beside them', async () => {
    team = 2;
    await run();
    expect(atOnce.most).toBeLessThanOrEqual(3);
    expect(names().filter((n) => PIECES.includes(n))).toHaveLength(7);
  });

  it('lets the supervisor send a piece back once, while the others go on', async () => {
    const back: string[] = [];
    act = async (w, o, n) => {
      // At work until the other scene was looked at, however slow this computer is.
      if (w === 'the-end' && n === 1) for (let i = 0; i < 1000 && !back.length; i++) await wait(20);
      normal(w, o);
      if (w === 'look' && o.prompt.includes('scenes/deep-water/scene.mp4')) { review(o, { 'deep-water': 'The water is green, and should be blue.', nobody: 'There is no such piece.' }); back.push(states()['the-end']); }
    };
    await run();
    expect(back).toEqual(['working']);
    expect(names().filter((n) => n === 'deep-water')).toHaveLength(2);
    expect(call('deep-water', 1).sessionId).toMatch(/^s-deep-water/);
    expect(call('deep-water', 1).prompt).toMatch(/^The supervisor looked at scenes\/deep-water\/scene\.mp4[^]*should be blue/);
    expect(call('join').prompt).toContain('changed after you sent it back');
    expect(log()).toContain('Supervisor: Sent "deep water" back: The water is green, and should be blue.');
  });

  it('keeps the first version when a change breaks it', async () => {
    act = async (w, o, n) => {
      if (w === 'the-end') await wait(200);
      if (w === 'deep-water' && n > 1) return writeFileSync(join(o.job.dir, o.folder!, 'scene.mp4'), 'broken');
      normal(w, o);
      if (w === 'look' && o.prompt.includes('- deep-water')) review(o, { 'deep-water': 'Make it livelier.' });
    };
    await run();
    expect(states()['deep-water']).toBe('done');
    expect(readFileSync(join(v.dir, 'scenes', 'deep-water', 'scene.mp4')).equals(readFileSync(scene))).toBe(true);
  });

  it('gives a piece that failed to someone new, with the supervisor\'s advice', async () => {
    act = async (w, o, n) => {
      if (w === 'fish' && n <= 3) return;
      normal(w, o);
      if (w === 'look' && o.prompt.includes('DID NOT WORK OUT')) review(o, { fish: 'Build it from three spheres.' });
    };
    await run();
    expect(names().filter((n) => n === 'fish')).toHaveLength(4);
    expect(call('fish', 1).prompt).toContain('There is no fish.blend');
    expect(call('fish', 3).sessionId).toBeNull();
    expect(call('fish', 3).prompt).toContain('Build it from three spheres.');
    // Nobody who needs it starts before it is there.
    expect(names().indexOf('the-light')).toBeGreaterThan(names().lastIndexOf('fish'));
    expect(states().fish).toBe('done');
  });

  it('goes on without a hopeless piece', async () => {
    act = (w, o) => { if (w !== 'fish' && w !== 'the-light') normal(w, o); };
    await run();
    expect(states()).toMatchObject({ fish: 'missing', 'the-light': 'missing', 'the-end': 'done' });
    expect(call('the-end').prompt).toContain('Glass fish is missing. Build a simple one yourself');
    expect(call('join').prompt).toContain('the light, 4 seconds: MISSING');
  });

  it('has the supervisor record the voice when nobody else could', async () => {
    act = (w, o) => { if (w !== 'voice') normal(w, o); };
    await run();
    expect(states().voice).toBe('missing');
    expect(call('sound').prompt).toContain('Leave room for it');
    expect(call('sound').prompt).not.toContain('voice/lines.json');
    expect(call('join').prompt).toContain('The narration is missing: record the lines');
  });

  it('checks what can be measured before anyone else sees it', async () => {
    act = (w, o, n) => {
      if (w === 'deep-water' && n === 1) return copyFileSync(whole, join(o.job.dir, o.folder!, 'scene.mp4'));
      if (w === 'voice' && n === 1) { copyFileSync(mix, join(o.job.dir, 'voice', '01.wav')); return; }
      if (w === 'sound' && n === 1) return copyFileSync(line, join(o.job.dir, 'sound', 'mix.wav'));
      normal(w, o);
    };
    await run();
    expect(call('deep-water', 1).prompt).toContain('It runs 12.0 seconds instead of 4.0.');
    expect(call('voice', 1).prompt).toContain('voice/01.wav runs 12.0 seconds, but there are only 4.5 until the next line.');
    expect(call('voice', 1).prompt).toContain('voice/02.wav does not exist.');
    expect(call('sound', 1).prompt).toContain('It runs 2.0 seconds instead of 12.0.');
  });

  it('continues where it was after a restart, without doing finished pieces again', async () => {
    const stop = new AbortController();
    act = async (w, o, n) => { if (w === 'the-end' && n === 1) { await wait(400); stop.abort(); throw new Error('Stopped'); } if (w === 'the-light' && n === 1) { await wait(500); throw new Error('Stopped'); } normal(w, o); };
    await expect(run(stop.signal)).rejects.toThrow();
    v = db.video('v1')!; // As the next start of the app would find it.
    expect(states()).toMatchObject({ voice: 'done', fish: 'done', 'the-light': 'working', 'the-end': 'working' });
    calls = [];
    await run();
    expect(names().filter((n) => PIECES.includes(n)).sort()).toEqual(['the-end', 'the-light']);
    expect(call('the-light').sessionId).toMatch(/^s-the-light/);
    expect(call('the-light').prompt).toContain('You were interrupted');
  });

  it('stops everyone at a limit and keeps what is finished', async () => {
    act = async (w, o) => { if (w === 'the-light') throw new LimitError(5); await wait(w === 'plan' ? 0 : 50); normal(w, o); };
    await expect(run()).rejects.toBeInstanceOf(LimitError);
    expect(states()).toMatchObject({ voice: 'done', fish: 'done', 'the-light': 'working', 'the-end': 'ready' });
  });

  it('hands changes of the finished video out as well', async () => {
    inspection = { verdict: 'fix', note: 'Almost.', problems: ['The light is too dim.'] };
    act = async (w, o) => { normal(w, o); if (w === 'revise') review(o, { 'deep-water': 'Start closer.', 'the-end': 'End faster.', fish: 'Not possible any more.' }); if (w === 'fix') review(o, { 'the-light': 'Make it brighter.' }); };
    await run();
    const after = names().slice(names().indexOf('join') + 1);
    expect(after[0]).toBe('revise');
    expect(after.slice(1, 3).sort()).toEqual(['deep-water', 'the-end']);
    expect(after.slice(3)).toEqual(['rejoin', 'fix', 'the-light', 'rejoin']);
    expect(call('rejoin').prompt).toContain('scenes/deep-water/scene.mp4, scenes/the-end/scene.mp4');
    // The same for the owner.
    calls = [];
    v.feedback = 'A calmer beginning';
    v.making = { ...v.making!, step: 'assemble', begun: false };
    act = (w, o) => { normal(w, o); if (w === 'change') review(o, { 'deep-water': 'Slower.' }); };
    await run();
    expect(names()).toEqual(['change', 'deep-water', 'rejoin']);
  });

  it('works alone when the plan stays unusable or there is no room for a team', async () => {
    act = (w, o) => (w === 'plan' ? writeFileSync(join(o.job.dir, 'plan.json'), JSON.stringify(plan(90))) : normal(w, o));
    await run();
    expect(names()).toEqual(['plan', 'plan', 'join', 'revise']);
    expect(calls[1].o.prompt).toContain('add up to 270 seconds');
    expect(calls[2].o.prompt).toContain('Make the whole video yourself after all.');
  });

  it('refuses plans that point outside their folder or do not fit together', async () => {
    const good = plan();
    for (const [bad, why] of [
      [{ ...good, scenes: [{ ...good.scenes[0], id: '../../evil' }, good.scenes[1]] }, 'scenes'],
      [{ ...good, scenes: good.scenes.map((s) => ({ ...s, id: 'voice' })) }, 'used twice or reserved'],
      [{ ...good, models: [] }, 'not in "models"'],
      [{ ...good, lines: [{ scene: 'the-end', at: 9, text: 'Too late.' }] }, 'is not inside a scene'],
    ] as const) {
      calls = [];
      v.sessionId = null;
      v.making = { step: 'plan', pieces: [], inspection: null };
      act = (w, o) => { normal(w, o); if (w === 'plan') writeFileSync(join(o.job.dir, 'plan.json'), JSON.stringify(bad)); };
      await run();
      expect(names().slice(0, 3)).toEqual(['plan', 'plan', 'join']);
      expect(calls[1].o.prompt).toContain(why);
    }
    expect(existsSync(join(root, 'evil'))).toBe(false);
  });

  it('finishes a video that an older version was in the middle of', async () => {
    writeFileSync(join(v.dir, 'plan.json'), '{}');
    v.making = { step: 'scenes', team: true, led: true, inspection: null, scenes: NAMES.map((id, n) => ({ id, name: id, seconds: 4, task: 'Something moves.', state: n ? 'waiting' : 'done', sessionId: null, via: null })) } as unknown as Video['making'];
    await run();
    expect(names().slice(0, 2).sort()).toEqual(['the-end', 'the-light']);
    expect(call('join').prompt).toContain('The sound: not made yet.');
    expect(v.making!.pieces.map((p) => p.role)).toEqual(['scene', 'scene', 'scene']);
  });

  it('finishes a video that was begun before there were teams', async () => {
    delete v.making;
    v.sessionId = 'old';
    await run();
    expect(names()).toEqual(['join']);
    expect(calls[0].o.sessionId).toBe('old');
  });
});

describe('work that gets nowhere', () => {
  /** Stops the first runs of one piece. */
  const stop = (piece: string, times: number, e: () => Error) => { act = (w, o, n) => { if (w === piece && n <= times) throw e(); return normal(w, o); }; };

  it('goes on in the same conversation, with a question about what took so long', async () => {
    stop('the-light', 1, () => new StalledError('long', 95));
    await run();
    expect(call('the-light', 1)).toMatchObject({ sessionId: expect.stringMatching(/^s-the-light/) });
    expect(call('the-light', 1).prompt).toMatch(/^You were stopped: after 95 minutes/);
    expect(call('the-light', 1).prompt).toContain('Find out what took the time');
    expect(states()['the-light']).toBe('done');
    expect(log()).toContain('the light: Not done after 95 minutes of work. Stopped it, and Claude thinks again about how to do it');
  });

  it('is begun by someone new the second time, and then the supervisor decides', async () => {
    stop('the-light', 3, () => new StalledError('program', 12, 'EffectCraft'));
    await run();
    expect(call('the-light', 2).sessionId).toBe(null);
    expect(call('the-light', 2).prompt).toContain('Someone else began this and was stopped: EffectCraft did not get anywhere for 12 minutes');
    expect(call('the-light', 2).prompt).toContain('Something moves slowly');
    expect(calls.filter((c) => c.who === 'the-light')).toHaveLength(3);
    expect(log().some((t) => /^the light: This did not work out .*The supervisor decides$/.test(t))).toBe(true);
    // The others were not held up.
    expect(states()['deep-water']).toBe('done');
  });

  it('is asked once more when the AI does not answer, and then another AI takes over without a lost attempt', async () => {
    stop('fish', 2, () => new StalledError('ai', 20));
    await expect(run()).rejects.toBeInstanceOf(DownError);
    expect(calls.filter((c) => c.who === 'fish')).toHaveLength(2);
    expect(states().fish).toBe('working'); // It goes on from there.
  });

  it('has a time that fits the work, and never ends the supervisor for good', () => {
    const piece = (role: 'thumbnail' | 'scene', seconds = 8) => ({ id: 'x', role, name: 'x', task: '', needs: [], seconds, state: 'working' as const, sessionId: null, via: null });
    const minutes = (ms: number | undefined) => ms && Math.round(ms / 60_000);
    expect([piece('thumbnail'), piece('scene'), piece('scene', 30)].map((p) => minutes(patienceFor(v, p, true, 0)))).toEqual([40, 104, 230]);
    expect([0, 2].map((n) => minutes(patienceFor(v, undefined, true, n)))).toEqual([90, undefined]);
  });
});
