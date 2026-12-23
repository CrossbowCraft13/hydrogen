import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProduceOptions } from '../../src/main/agents/claude';
import { LimitError } from '../../src/main/agents/errors';
import { Db } from '../../src/main/db';
import { Maker } from '../../src/main/maker';
import { CLAUDE_ROUTE } from '../../src/main/providers/router';
import type { Video } from '../../src/shared/types';
import { real } from '../integration/find';

const root = mkdtempSync(join(tmpdir(), 'hydrogen-team-'));
const [whole, scene, thumb] = ['whole.mp4', 'scene.mp4', 'thumb.png'].map((f) => join(root, f));
const NAMES = ['deep-water', 'the-light', 'the-end'];
const plan = (seconds = 4) => ({ scenes: NAMES.map((id) => ({ id, name: id.replace('-', ' '), seconds, task: 'Something moves slowly through the picture.' })) });

beforeAll(() => {
  const ff = (...a: string[]) => execFileSync(real.ffmpeg!, ['-y', '-v', 'error', ...a]);
  ff('-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=24:d=12', '-f', 'lavfi', '-i', 'sine=f=330:d=12', '-af', 'volume=2', '-preset', 'ultrafast', '-shortest', whole);
  ff('-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=24:d=4', '-preset', 'ultrafast', scene);
  ff('-f', 'lavfi', '-i', 'testsrc2=s=1280x720', '-frames:v', '1', thumb);
});

let db: Db;
let v: Video;
let calls: { who: string; o: ProduceOptions }[];
let act: (who: string, o: ProduceOptions, n: number) => Promise<void> | void;
let team: number;
let atOnce: { now: number; most: number };
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const who = (o: ProduceOptions) => o.folder?.replace('scenes/', '') ?? (/^You lead a team that makes this/.test(o.prompt) || o.prompt.startsWith('plan.json') ? 'lead' : /revise it once/.test(o.prompt) ? 'revise' : /^Hermes, who runs/m.test(o.prompt) ? 'fix' : 'assemble');

function maker() {
  return new Maker({
    db, router: { pick: () => CLAUDE_ROUTE, nextFree: () => 0, explain: (_r, e) => e }, team: () => team, cores: 12, say: () => {}, changed: () => {}, frames: async () => 'F1: A fish.',
    studio: async () => ({ blender: 'b', filmcraft: 'f', media: { ffmpeg: real.ffmpeg!, ffprobe: real.ffprobe! }, encoders: ['libx264'], gpu: false, craft: () => [] }),
    background: () => ({ well: [], badly: [], look: null, kept: [] }), ask: async (_p, schema) => schema.parse({ verdict: 'publish', note: 'Good.', problems: [] }),
    claude: { produce: async (o) => {
      const w = who(o);
      calls.push({ who: w, o });
      if (!o.sessionId) o.onSession(`s-${w}-${calls.length}`);
      atOnce.most = Math.max(atOnce.most, ++atOnce.now);
      try { await wait(20); await act(w, o, calls.filter((c) => c.who === w).length); } finally { atOnce.now--; }
    } },
  });
}
const normal = (w: string, o: ProduceOptions) => {
  const { dir } = o.job;
  if (w === 'lead') writeFileSync(join(dir, 'plan.json'), JSON.stringify(plan()));
  else if (o.folder) copyFileSync(scene, join(dir, o.folder, 'scene.mp4'));
  else { copyFileSync(whole, join(dir, 'final.mp4')); copyFileSync(thumb, join(dir, 'thumbnail.png')); }
};
const run = (signal = new AbortController().signal) => maker().make(v, signal);
const names = () => calls.map((c) => c.who);

beforeEach(() => {
  const dir = mkdtempSync(join(root, 'v-'));
  db = new Db(join(dir, 'h.db'));
  v = {
    id: 'v1', status: 'producing', format: 'video', title: 'Fish', dir: join(dir, 'video'), sessionId: null, feedback: null, youtubeId: null, uploadUrl: null, publishAt: null, publishedAt: null, details: null, critique: null,
    brief: { title: 'Fish', format: 'video', hook: 'A light', premise: 'A fish finds a light', beats: ['a', 'b', 'c'], style: 'dark', targetSeconds: 12, whyItShouldWork: '' }, reviewed: [], attempts: 0, error: null, createdAt: 1, updatedAt: 1,
    making: { step: 'plan', scenes: [], inspection: null },
  };
  mkdirSync(v.dir);
  db.saveVideo(v);
  calls = [];
  atOnce = { now: 0, most: 0 };
  team = 3;
  act = normal;
});

describe('a team of Claudes', () => {
  it('prepares alone, animates side by side, and puts it together alone', async () => {
    await run();
    expect(names()).toEqual(['lead', ...NAMES, 'assemble', 'revise']);
    expect(atOnce.most).toBe(3);
    expect(v.making).toMatchObject({ step: 'done', inspection: { verdict: 'publish' } });
    expect(v.making!.scenes.map((s) => s.state)).toEqual(['done', 'done', 'done']);
    const animator = calls[1].o;
    expect(animator).toMatchObject({ folder: 'scenes/deep-water', sessionId: null, job: { part: 'deep-water', threads: 4 } });
    expect(animator.prompt).toContain('scenes/deep-water/scene.mp4: 1920x1080');
    expect(calls[2].o.prompt).toContain('The scene before yours, by someone else: deep water.');
    // The lead goes on in its own conversation.
    expect(calls[4].o.sessionId).toBe('s-lead-1');
  });

  it('never runs more at once than allowed', async () => {
    team = 2;
    await run();
    expect(atOnce.most).toBe(2);
    expect(names()).toHaveLength(6);
  });

  it('continues where it was after a restart, without doing finished scenes again', async () => {
    const stop = new AbortController();
    act = async (w, o, n) => { if (w === 'the-end' && n === 1) { stop.abort(); throw new Error('Stopped'); } if (w === 'the-light' && n === 1) { await wait(60); throw new Error('Stopped'); } normal(w, o); };
    await expect(run(stop.signal)).rejects.toThrow();
    v = db.video('v1')!; // As the next start of the app would find it.
    expect(v.making!.scenes.map((s) => s.state)).toEqual(['done', 'working', 'working']);
    calls = [];
    await run();
    expect(names()).toEqual(['the-light', 'the-end', 'assemble', 'revise']);
    expect(calls[0].o.sessionId).toMatch(/^s-the-light/);
    expect(calls[0].o.prompt).toContain('You were interrupted');
  });

  it('sends one scene back when it has the wrong length, and gives a hopeless one to the lead', async () => {
    act = (w, o, n) => {
      if (w === 'deep-water' && n === 1) return copyFileSync(whole, join(o.job.dir, o.folder!, 'scene.mp4'));
      if (w === 'the-light') return;
      normal(w, o);
    };
    await run();
    expect(calls.filter((c) => c.who === 'deep-water')[1].o.prompt).toContain('It runs 12.0 seconds instead of 4.0.');
    expect(names().filter((n) => n === 'the-light')).toHaveLength(3);
    expect(v.making!.scenes.map((s) => s.state)).toEqual(['done', 'missing', 'done']);
    expect(calls.find((c) => c.who === 'assemble')!.o.prompt).toContain('the light, 4 seconds: MISSING');
  });

  it('stops everyone at a limit and keeps what is finished', async () => {
    act = async (w, o) => { if (w === 'the-light') throw new LimitError(5); await wait(w === 'lead' ? 0 : 50); normal(w, o); };
    await expect(run()).rejects.toBeInstanceOf(LimitError);
    expect(v.making!.scenes.map((s) => s.state)).toEqual(['done', 'working', 'done']);
  });

  it('works alone when the plan stays unusable or there is no room for a team', async () => {
    act = (w, o) => (w === 'lead' ? writeFileSync(join(o.job.dir, 'plan.json'), JSON.stringify(plan(90))) : normal(w, o));
    await run();
    expect(names()).toEqual(['lead', 'lead', 'assemble', 'revise']);
    expect(calls[1].o.prompt).toContain('add up to 270 seconds');
    expect(calls[2].o.prompt).toContain('Make the whole video yourself after all.');
  });

  it('refuses a plan that points outside its folder', async () => {
    act = (w, o) => (w === 'lead' ? writeFileSync(join(o.job.dir, 'plan.json'), JSON.stringify({ scenes: [{ ...plan().scenes[0], id: '../../evil' }, plan().scenes[1]] })) : normal(w, o));
    await run();
    expect(names()).toEqual(['lead', 'lead', 'assemble', 'revise']);
    expect(existsSync(join(root, 'evil'))).toBe(false);
  });

  it('finishes a video that was begun before there were teams', async () => {
    delete v.making;
    v.sessionId = 'old';
    await run();
    expect(names()).toEqual(['assemble']);
    expect(calls[0].o.sessionId).toBe('old');
  });
});
