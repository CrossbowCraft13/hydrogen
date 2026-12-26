import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProduceOptions } from '../../src/main/agents/claude';
import { LimitError } from '../../src/main/agents/errors';
import { Db } from '../../src/main/db';
import { Engine, type EngineDeps } from '../../src/main/engine';
import { KeptLibrary } from '../../src/main/keep';
import { answered, fileName, saveCopy, takeMedia, unready } from '../../src/main/order';
import { ProgressMeter } from '../../src/main/progress';
import { CLAUDE_ROUTE } from '../../src/main/providers/router';
import { Registry } from '../../src/main/registry';
import { EMPTY_ORDER, notNeeded, type Order } from '../../src/shared/types';
import { real } from '../integration/find';

const root = mkdtempSync(join(tmpdir(), 'hydrogen-single-'));
const [whole, upright, scene, picture, mix] = ['whole.mp4', 'upright.mp4', 'scene.mp4', 'Beach Day (1).png', 'mix.wav'].map((f) => join(root, f));
const tools = { ffmpeg: real.ffmpeg!, ffprobe: real.ffprobe! };

beforeAll(() => {
  const ff = (...a: string[]) => execFileSync(real.ffmpeg!, ['-y', '-v', 'error', ...a]);
  const sound = ['-f', 'lavfi', '-i', 'sine=f=330:d=12', '-af', 'volume=2', '-preset', 'ultrafast', '-shortest'];
  ff('-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=24:d=12', ...sound, whole);
  ff('-f', 'lavfi', '-i', 'testsrc2=s=720x1280:r=24:d=12', ...sound, upright);
  ff('-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=24:d=6', '-preset', 'ultrafast', scene);
  ff('-f', 'lavfi', '-i', 'testsrc2=s=1280x720', '-frames:v', '1', picture);
  ff('-f', 'lavfi', '-i', 'sine=f=330:d=12', mix);
});

let home: string;
let db: Db;
let order: Order;
let engine: Engine;
let hermes: string[];
let claude: ProduceOptions[];
let act: (o: ProduceOptions) => void;
let team: number;
let now: number;
let soul: string;
let limit: number;
/** When the plan refreshes, if Claude Code would say that it is used up. */
let used: number;

/** Nothing of YouTube may be touched, so all of it throws. */
const youtube = new Proxy({}, { get: (_t, name) => () => { throw new Error(`YouTube was asked: ${String(name)}`); } }) as EngineDeps['youtube'];
const finish = (o: ProduceOptions) => { copyFileSync(o.job.format === 'short' ? upright : whole, join(o.job.dir, 'final.mp4')); copyFileSync(picture, join(o.job.dir, 'thumbnail.png')); };
const video = () => db.videos()[0];

function open(): Engine {
  return new Engine({
    db, youtube, now: () => now, single: { order: () => order, media: join(home, 'media') }, videosDir: join(home, 'videos'), kit: 'resources/hydrogen_kit.py', region: 'US', team: () => team, renders: 2, cores: 8,
    router: { pick: () => (now < limit ? null : CLAUDE_ROUTE), limited: (_id, until) => { limit = until; }, unwell: () => {}, limitedUntil: () => (limit > now ? limit : null), nextFree: () => limit, explain: (r, e) => { if (e instanceof LimitError) e.route = r.id; return e; } }, checkPlan: async () => { if (used > now) limit = used; }, kept: new KeptLibrary(join(home, 'kept'), db),
    channelName: () => 'none', blocked: () => null, changed: () => {}, signedOut: () => {}, keyRefused: () => {}, youtubeLost: () => {},
    studio: async () => ({ blender: 'b', filmcraft: 'f', media: tools, encoders: ['libx264'], gpu: false, craft: () => ['filmcraft', 'effectcraft', 'soundcraft', 'photocraft'].map((id) => ({ id, command: 'x', args: [] })) }),
    hermes: { writeSoul: (t) => { soul = t; }, ask: async (prompt, schema) => {
      hermes.push(prompt);
      if (prompt.startsWith('The owner ordered')) return schema.parse({ title: 'Rocket birthday', format: 'video', hook: 'A rocket', premise: 'A rocket visits the planets', beats: ['a', 'b'], style: 'bright', targetSeconds: 12, whyItShouldWork: 'It is what they asked for.' });
      if (prompt.startsWith('The video is finished')) return schema.parse({ title: 'Rocket birthday!', description: 'A rocket says happy birthday.', tags: [], categoryId: '1', realisticSyntheticContent: false });
      return schema.parse({ verdict: 'publish', note: 'Good.', problems: [] });
    } },
    claude: { look: async () => 'F1: A rocket.', produce: async (o) => { claude.push(o); if (!o.sessionId) o.onSession(`s${claude.length}`); act(o); return 'Done.'; } },
  });
}

beforeEach(() => {
  home = mkdtempSync(join(root, 'one-'));
  now = Date.now();
  db = new Db(join(home, 'h.db'), () => now);
  db.updateSettings({ onboarded: true });
  order = { ...EMPTY_ORDER, about: 'A birthday video for my sister, who loves space.' };
  [hermes, claude, team, soul, act] = [[], [], 1, '', finish];
  limit = used = 0;
  engine = open();
});
afterEach(async () => { engine.stop(); await engine.settled(); });

describe('one video without a channel', () => {
  it('goes from the order to the owner, and never near YouTube', async () => {
    await engine.kick();
    const v = video();
    expect(v).toMatchObject({ status: 'awaiting_approval', format: 'video', title: 'Rocket birthday!', youtubeId: null, order: { about: order.about } });
    expect(v.making).toMatchObject({ step: 'done', inspection: { verdict: 'publish' } });
    expect(soul).toContain('one single video');
    expect(hermes).toHaveLength(3); // The plan, the inspection and the title.
    for (const p of [...hermes, ...claude.filter((c) => c.prompt.startsWith('You are')).map((c) => c.prompt)]) { expect(p).toContain('who loves space'); expect(p).not.toMatch(/YouTube channel|the channel/i); }
    expect(engine.status()).toMatchObject({ phase: 'waiting', text: 'Your video is ready' });
    expect(db.notices(1)[0]).toMatchObject({ kind: 'action', title: 'Your video is ready', action: { type: 'review' } });
    // Nothing else is planned after it.
    now += 40 * 24 * 3_600_000;
    await engine.kick();
    expect(db.videos()).toHaveLength(1);
    expect(engine.nextWork()).toBeNull();
  });

  it('is changed as often as the owner likes, also after the download', async () => {
    await engine.kick();
    engine.approve(video().id);
    await engine.settled();
    expect(video().status).toBe('finished');
    expect(engine.status().text).toBe('Your video is done');
    claude = [];
    engine.requestChanges(video().id, 'Make the rocket red');
    await engine.settled();
    expect(claude[0]).toMatchObject({ sessionId: 's1' });
    expect(claude[0].prompt).toContain('Make the rocket red');
    expect(video().status).toBe('awaiting_approval');
    expect(existsSync(join(video().dir, 'final.mp4'))).toBe(true);
  });

  it('keeps the shape and the length that were ordered', async () => {
    order = { ...order, format: 'short', seconds: 15 };
    await engine.kick();
    expect(video().brief).toMatchObject({ format: 'short', targetSeconds: 15 });
    expect(claude[0].job).toMatchObject({ format: 'short', targetSeconds: 15 });
  });

  it('hands over the owner\'s files, and nothing that was left out', async () => {
    const { added } = await takeMedia(tools, join(home, 'media'), join(home, 'previews'), [picture], []);
    order = { ...order, media: added, use: 'Start with it', without: ['blender', 'photocraft', 'filmcraft'], narration: false };
    await engine.kick();
    const [first] = claude;
    expect(readdirSync(join(video().dir, 'media'))).toEqual(['beach-day-1.png']);
    expect(existsSync(join(home, 'media'))).toBe(false);
    expect(first.prompt).toContain('media/beach-day-1.png: picture, 1280x720');
    expect(first.prompt).toContain('Start with it');
    expect(first.prompt).not.toMatch(/blender runs|hydrogen_kit|narrate|PhotoCraft finishes/);
    expect(first.job).toMatchObject({ blender: null, filmcraft: null });
    expect(first.craft.map((c) => c.id)).toEqual(['effectcraft', 'soundcraft']);
  });

  it('is shared out to a team that has no Blender', async () => {
    team = 4;
    order = { ...order, without: ['blender'], narration: false };
    const plan = (models: object[]) => ({ scenes: ['one', 'two'].map((id) => ({ id, name: id, seconds: 6, task: 'Something moves slowly through the picture.', uses: [] })), models, sound: 'Slow and deep, with bells.' });
    let plans = 0;
    act = (o) => {
      const { dir, role } = o.job;
      if (role === 'scene') return copyFileSync(scene, join(dir, o.folder!, 'scene.mp4'));
      if (role === 'sound') return copyFileSync(mix, join(dir, 'sound', 'mix.wav'));
      if (/plan\.json cannot be used|Your job now is only the plan/.test(o.prompt)) {
        writeFileSync(join(dir, 'style.md'), 'Blue.');
        return writeFileSync(join(dir, 'plan.json'), JSON.stringify(plan(plans++ ? [] : [{ id: 'rocket', name: 'Rocket', task: 'A red rocket, two meters tall.' }])));
      }
      if (/^# Reports|review\.json/m.test(o.prompt)) writeFileSync(join(dir, 'review.json'), '{"back": []}');
      finish(o);
    };
    await engine.kick();
    expect(plans).toBe(2);
    expect(claude[1].prompt).toContain('There are no model builders');
    expect(video().making!.pieces.map((p) => [p.id, p.app, p.state])).toEqual([['one', 'effectcraft', 'done'], ['two', 'effectcraft', 'done'], ['sound', undefined, 'done']]);
    expect(video().status).toBe('awaiting_approval');
  });

  it('waits for a limit and goes on, and can be tried again when it was given up on', async () => {
    act = () => { throw new LimitError(now + 3_600_000); };
    await engine.kick();
    expect(engine.status().phase).toBe('waiting');
    expect(video().attempts).toBe(0);
    act = () => { throw new Error('The disk is full.'); };
    for (let i = 0; i < 4; i++) { now += 3_700_000; await engine.kick(); }
    expect(video()).toMatchObject({ status: 'failed', error: 'The disk is full.' });
    expect(db.notices(1)[0].title).toBe('Your video could not be made');
    expect(engine.status().text).toBe('This video did not work out');
    act = finish;
    engine.retry(video().id);
    await engine.settled();
    expect(video().status).toBe('awaiting_approval');
    expect(() => engine.retry(video().id)).toThrow('not waiting for another try');
  });

  it('is not begun on a used up plan', async () => {
    used = now + 3 * 3_600_000;
    await engine.kick();
    expect(engine.status()).toMatchObject({ phase: 'waiting', until: used });
    expect(hermes).toHaveLength(0);
    now = used;
    await engine.kick();
    expect(video().status).toBe('awaiting_approval');
  });

  it('shows its steps without an upload', async () => {
    const meter = new ProgressMeter(db, () => now);
    expect(meter.read({ phase: 'planning', text: 'Hermes is planning your video', until: null }, 'manual')).toMatchObject({ title: 'Your video' });
    await engine.kick();
    const ready = meter.read(engine.status(), 'manual')!;
    expect(ready.steps.map((s) => s.name)).not.toContain('Upload');
    expect(ready.steps.at(-1)).toMatchObject({ name: 'Your review', state: 'active' });
    engine.approve(video().id);
    await engine.settled();
    expect(meter.read(engine.status(), 'manual')).toMatchObject({ percent: 100, left: null });
  });
});

describe('the order', () => {
  it('takes files under plain names, and names the ones it cannot read', async () => {
    const broken = join(root, 'broken.mp4');
    writeFileSync(broken, 'nothing');
    const { added, refused } = await takeMedia(tools, join(home, 'media'), join(home, 'previews'), [picture, picture, whole, mix, broken, join(root, 'notes.txt')], []);
    expect(added.map((m) => [m.file, m.kind, m.sound])).toEqual([['beach-day-1.png', 'picture', false], ['beach-day-1-2.png', 'picture', false], ['whole.mp4', 'video', true], ['mix.wav', 'sound', false]]);
    expect(added[2]).toMatchObject({ width: 1280, height: 720 });
    expect(refused).toEqual(['broken.mp4', 'notes.txt']);
    expect(readdirSync(join(home, 'media')).sort()).toEqual(['beach-day-1-2.png', 'beach-day-1.png', 'mix.wav', 'whole.mp4']);
    expect(readdirSync(join(home, 'previews'))).toHaveLength(3);
    expect(existsSync(picture)).toBe(true);
  });

  it('only accepts answers to its questions', () => {
    const programs = ['blender', 'effectcraft', 'filmcraft'];
    const o = answered(EMPTY_ORDER, { about: '  A rocket  ', seconds: 5000, without: ['blender', 'windows'], media: [{ file: '../secret' }] } as never, programs);
    expect(o).toMatchObject({ about: 'A rocket', seconds: 1800, without: ['blender'], media: [] });
    // Another shape has other lengths.
    expect(answered(o, { format: 'short' }, programs).seconds).toBeNull();
    expect(answered(o, { format: 'short', seconds: 600 }, programs).seconds).toBe(170);
  });

  it('says what is missing before it starts', () => {
    expect(unready(EMPTY_ORDER)).toContain('what the video should be about');
    expect(unready({ ...order, without: ['blender', 'effectcraft', 'anicraft'] })).toContain('make the pictures');
    expect(unready({ ...order, without: ['blender'] })).toBeNull();
    // The narrator's voice comes from FilmCraft.
    expect(notNeeded({ without: ['blender', 'filmcraft'], narration: true })).toEqual(['blender']);
    expect(notNeeded({ without: ['blender', 'filmcraft'], narration: false })).toEqual(['blender', 'filmcraft']);
  });

  it('saves under a name that Windows accepts', async () => {
    expect(fileName('What: is "this"? A/B...')).toBe('What is this A B.mp4');
    expect(fileName('???')).toBe('Video.mp4');
    await saveCopy(whole, join(home, 'copy.mp4'));
    expect(readFileSync(join(home, 'copy.mp4')).equals(readFileSync(whole))).toBe(true);
    await expect(saveCopy(join(home, 'gone.mp4'), join(home, 'x.mp4'))).rejects.toThrow('not there any more');
  });
});

describe('the list of tabs', () => {
  it('keeps single videos behind the channels, and counts only channels as channels', () => {
    const r = new Registry(home, db);
    const one = r.add('singles');
    expect(r.active()).toBe(one);
    const channel = r.add();
    expect(r.ids()).toEqual(['main', channel, one]);
    expect([r.isSingle(one), r.isSingle(channel)]).toEqual([true, false]);
    expect(r.dir(one)).toBe(join(home, 'singles', one));
    r.remove(channel, null);
    expect(() => r.remove('main', null)).toThrow('at least one channel');
    r.select(one);
    mkdirSync(r.dir(one), { recursive: true });
    const dir = r.dir(one);
    r.removeSingle(one);
    expect([r.ids(), r.active(), r.leftovers()]).toEqual([['main'], 'main', [dir]]);
    r.cleared(dir);
    expect(r.leftovers()).toEqual([]);
    r.removeSingle('main');
    expect(r.ids()).toEqual(['main']);
  });
});
