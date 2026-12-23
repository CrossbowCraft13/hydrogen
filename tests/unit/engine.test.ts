import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { LimitError } from '../../src/main/agents/errors';
import { Db } from '../../src/main/db';
import { Engine, type EngineDeps } from '../../src/main/engine';
import { YouTube, type Tokens } from '../../src/main/youtube';
import type { Settings } from '../../src/shared/types';
import { real } from '../integration/find';
import { startGoogle } from '../mocks/google.mjs';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const root = mkdtempSync(join(tmpdir(), 'hydrogen-engine-'));
const good = join(root, 'good.mp4');
const thumb = join(root, 'thumb.png');
const silent = join(root, 'silent.mp4');

const IDEAS = ['Glass squid lanterns below the twilight ocean', 'Volcano plumbing explained with marbles', 'Tiny robots repair a broken clock tower', 'Desert ants navigate using polarised skies',
  'Paper airplanes versus hurricane winds', 'Mushroom networks trading sugar underground', 'Suspension bridges humming their secret songs', 'Comets carrying frozen perfume between planets', 'Beavers engineering accidental wetlands', 'Magnets levitating a miniature orchestra'];

beforeAll(() => {
  const ff = (...a: string[]) => execFileSync(real.ffmpeg!, ['-y', '-v', 'error', ...a]);
  ff('-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=24:d=31', '-f', 'lavfi', '-i', 'sine=f=330:d=31', '-af', 'volume=2', '-preset', 'ultrafast', '-shortest', good);
  ff('-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=24:d=31', '-preset', 'ultrafast', silent);
  ff('-f', 'lavfi', '-i', 'testsrc2=s=1280x720', '-frames:v', '1', thumb);
});

let g: Awaited<ReturnType<typeof startGoogle>>;
let db: Db;
let now: number;
let engine: Engine;
let prompts: { hermes: string[]; claude: string[] };
let makes: (n: number, dir: string) => void;
let hermesFails: Error | null;
let tellOwner: { title: string; body: string } | null;
let ideas: string[];
let lost: { claude: number; youtube: number };

function deps(): EngineDeps {
  let tokens: Tokens | null = { access: 'a', refresh: 'r', expires: 9e15 };
  return {
    db, now: () => now, videosDir: join(root, 'videos'), kit: 'resources/hydrogen_kit.py', region: 'US', channelName: () => 'Deep Things', blocked: () => null, changed: () => {},
    signedOut: () => { lost.claude++; }, youtubeLost: () => { lost.youtube++; },
    youtube: new YouTube({ client: () => ({ id: 'i', secret: 's' }), tokens: () => tokens, save: (t) => { tokens = t; } }, g.endpoints),
    studio: async () => ({ blender: 'b', filmcraft: 'f', media: { ffmpeg: real.ffmpeg!, ffprobe: real.ffprobe! }, encoders: ['libx264'], gpu: false, craft: () => [{ id: 'effectcraft', command: 'x', args: [] }] }),
    hermes: {
      writeSoul: () => {},
      ask: async (prompt: string, schema: any, o: any) => {
        prompts.hermes.push(prompt);
        if (hermesFails) throw hermesFails;
        if (prompt.startsWith('Decide')) return schema.parse({ title: ideas.shift(), format: 'video', hook: 'A light blinks on', premise: `A story of ${ideas.length} ${Math.random().toString(36)} ${'x'.repeat(12)}`, beats: ['a', 'b'], style: 'dark and glowing', targetSeconds: 50, whyItShouldWork: 'curiosity' });
        if (prompt.startsWith('The video is finished')) { expect(prompt).toContain('A squid in the dark.'); return schema.parse({ title: `${/Working title: (.*)/.exec(prompt)![1]}!`, description: 'All about it.', tags: ['sea'], categoryId: '27', realisticSyntheticContent: false }); }
        if (prompt.startsWith('Study')) return schema.parse({ lessons: [{ text: `Lesson ${prompts.hermes.length}`, evidence: 'one video' }], retireLessonIds: [], strategy: { postsPerWeek: 7, bestHour: 18, focus: 'Sea', formatMix: 'videos' }, tellTheOwner: tellOwner });
        return schema.parse({ score: 6, strengths: ['colour'], improvements: ['Light the subject from the side'] });
      },
    },
    claude: {
      look: async (image: string) => { expect(existsSync(image)).toBe(true); return 'A squid in the dark.'; },
      produce: async (o) => { prompts.claude.push(o.prompt); if (!o.sessionId) o.onSession(`s${prompts.claude.length}`); makes(prompts.claude.length, o.job.dir); },
    },
  };
}

const make = (dir: string, src = good) => { copyFileSync(src, join(dir, 'final.mp4')); copyFileSync(thumb, join(dir, 'thumbnail.png')); writeFileSync(join(dir, 'clip.mov'), 'big'); };
const start = (s: Partial<Settings> = {}) => { db.updateSettings({ onboarded: true, about: 'The deep sea', ...s }); engine = new Engine(deps()); return engine.kick(); };
const advanceTo = async (t: number) => { now = t; await engine.kick(); };
const idle = async () => { while ((engine as any).busy) await new Promise((r) => setTimeout(r, 20)); };

beforeEach(async () => {
  g = await startGoogle();
  now = new Date(2026, 11, 1, 10, 0).getTime();
  g.state.now = () => now;
  db = new Db(join(mkdtempSync(join(root, 'db-')), 'h.db'), () => now);
  prompts = { hermes: [], claude: [] };
  makes = (_n, dir) => make(dir);
  hermesFails = null;
  tellOwner = null;
  ideas = [...IDEAS];
  lost = { claude: 0, youtube: 0 };
});
afterEach(() => { engine.stop(); g.close(); });

describe('automatic mode', () => {
  it('publishes the first video at once, then keeps one scheduled ahead', async () => {
    await start({ mode: 'auto' });
    const [a, b] = db.videos();
    expect(a).toMatchObject({ status: 'published', youtubeId: 'vid1' });
    expect(a.critique?.score).toBe(6);
    expect(b.status).toBe('scheduled');
    expect(b.publishAt).toBeGreaterThan(now + DAY);
    expect(new Date(b.publishAt!).getHours()).toBe(17);
    expect(g.state.videos.get('vid1').status.privacyStatus).toBe('public');
    expect(g.state.videos.get('vid2').status).toMatchObject({ privacyStatus: 'private', publishAt: new Date(b.publishAt!).toISOString() });
    expect(g.state.thumbnails).toEqual(['vid1', 'vid2']);
    expect(engine.status()).toMatchObject({ phase: 'idle', until: b.publishAt });
    // Hermes' note on the first animation reaches Claude with the second brief.
    expect(prompts.claude[0]).not.toContain('Light the subject from the side');
    expect(prompts.claude[1]).toContain('Light the subject from the side');
    expect(existsSync(join(a.dir, 'final.mp4'))).toBe(true);
    expect(existsSync(join(a.dir, 'clip.mov'))).toBe(false);
  });

  it('runs a month alone, learning as results come in', async () => {
    ideas = Array.from({ length: 40 }, (_, i) => `${IDEAS[i % 10]} chapter${i}x${i * 7} unique${i}word special${i}thing other${i}part`);
    await start({ mode: 'auto', postsPerWeek: 3 });
    const from = now;
    for (let h = 6; h <= 24 * 14; h += 6) await advanceTo(from + h * HOUR);
    const out = db.videos('published');
    expect(out.length).toBeGreaterThanOrEqual(6);
    expect(out.length).toBeLessThanOrEqual(8);
    const times = out.map((v) => v.publishedAt!);
    for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1]).toBeGreaterThan(DAY);
    expect(db.lessons().length).toBeGreaterThan(3);
    expect(db.strategy()?.bestHour).toBe(18);
    expect(out[0].reviewed).toEqual([48, 168]);
    expect(prompts.hermes.filter((p) => p.startsWith('You') || p.includes('is published.')).length).toBe(out.length); // One critique each.
    expect(prompts.hermes.findLast((p) => p.startsWith('Study'))).toContain('The ending was too slow');
    expect(prompts.hermes.findLast((p) => p.startsWith('Decide'))).toMatch(/Lesson \d+/);
    expect(new Set(g.state.uploads.map((u: any) => u.meta.snippet.title)).size).toBe(g.state.uploads.length);
  });

  it('tells the owner only about big decisions', async () => {
    await start({ mode: 'auto' });
    await advanceTo(now + 3 * DAY);
    expect(db.notices().some((n) => n.kind === 'decision')).toBe(false);
    tellOwner = { title: 'More Shorts', body: 'They bring in most new viewers.' };
    await advanceTo(now + 7 * DAY);
    expect(db.notices().find((n) => n.kind === 'decision')?.title).toBe('More Shorts');
  });
});

describe('manual mode', () => {
  it('waits for approval and never uploads before it', async () => {
    await start();
    const [v] = db.videos();
    expect(db.videos()).toHaveLength(1);
    expect(v.status).toBe('awaiting_approval');
    expect(g.state.uploads).toHaveLength(0);
    expect(db.notices()[0].action).toMatchObject({ type: 'review', videoId: v.id });
    engine.approve(v.id, { title: 'My own title', description: 'Mine' });
    await idle();
    expect(g.state.videos.get('vid1').snippet).toMatchObject({ title: 'My own title', description: 'Mine' });
    expect(() => engine.approve(v.id)).toThrow('not waiting');
  });
  it('sends changes back to the same Claude session', async () => {
    await start();
    const [v] = db.videos();
    engine.requestChanges(v.id, 'Make the ending faster');
    await idle();
    expect(prompts.claude[1]).toContain('Make the ending faster');
    expect(db.video(v.id)).toMatchObject({ status: 'awaiting_approval', sessionId: 's1', feedback: null });
  });
  it('moves on after a discard', async () => {
    await start();
    engine.discard(db.videos()[0].id);
    await idle();
    expect(db.videos().map((v) => v.status)).toEqual(['discarded', 'awaiting_approval']);
  });
  it('publishes what is waiting when switched to automatic', async () => {
    await start();
    engine.setMode('auto');
    await idle();
    expect(db.videos('published')).toHaveLength(1);
  });
  it('suggests automatic once, after five clean approvals and some lessons', async () => {
    ideas = [...IDEAS];
    await start({ postsPerWeek: 14 });
    for (let i = 0; i < 3; i++) db.addLesson(`l${i}`, '', null);
    for (let i = 0; i < 6; i++) { engine.approve(db.videos('awaiting_approval')[0].id); await idle(); await advanceTo(now + DAY); }
    expect(db.notices().filter((n) => n.action?.type === 'set-mode')).toHaveLength(1);
    expect(db.settings().mode).toBe('manual');
  });
});

describe('when things go wrong', () => {
  it('has Claude fix a video that fails the check', async () => {
    makes = (n, dir) => make(dir, n === 1 ? silent : good);
    await start();
    expect(prompts.claude[1]).toContain('There is no sound.');
    expect(db.videos()[0].status).toBe('awaiting_approval');
  });
  it('gives up on a hopeless video and starts another', async () => {
    makes = (n, dir) => make(dir, n <= 9 ? silent : good);
    await start();
    for (let i = 0; i < 6; i++) await advanceTo(now + HOUR);
    expect(db.videos().map((v) => v.status)).toEqual(['failed', 'awaiting_approval']);
    expect(db.notices().some((n) => n.title === 'A video was given up on')).toBe(true);
  });
  it('waits for a usage limit to reset without counting it as a failure', async () => {
    hermesFails = new LimitError(now + 5 * HOUR);
    await start();
    expect(engine.status()).toMatchObject({ phase: 'waiting', until: now + 5 * HOUR });
    hermesFails = null;
    await advanceTo(now + HOUR);
    expect(db.videos()).toHaveLength(0);
    await advanceTo(now + 4 * HOUR + 1000);
    expect(db.videos()[0].status).toBe('awaiting_approval');
  });
  it('stops after repeated failures instead of burning usage', async () => {
    hermesFails = new Error('broken');
    await start();
    for (let i = 0; i < 10; i++) await advanceTo(now + 3 * HOUR);
    expect(db.settings().paused).toBe(true);
    expect(prompts.hermes).toHaveLength(6);
    hermesFails = null;
    engine.pause(false);
    await idle();
    expect(db.videos()[0].status).toBe('awaiting_approval');
  });
  it('picks up after a restart, without a second upload', async () => {
    await start({ mode: 'auto' });
    const v = db.videos()[1];
    v.status = 'publishing';
    db.saveVideo(v);
    engine = new Engine(deps());
    await engine.kick();
    expect(g.state.uploads).toHaveLength(2);
    expect(db.video(v.id)!.status).toBe('scheduled');
  });
  it('tries later when YouTube\'s daily limit is reached', async () => {
    g.state.quota = true;
    await start({ mode: 'auto' });
    expect(db.videos()[0]).toMatchObject({ status: 'publishing', attempts: 0 });
    g.state.quota = false;
    await advanceTo(now + 7 * HOUR);
    expect(db.videos()[0].status).toBe('published');
  });
  it('asks to reconnect when Google withdraws access', async () => {
    const d = deps();
    let tokens: Tokens | null = { access: 'a', refresh: 'r', expires: 0 };
    g.state.revoked = true;
    d.youtube = new YouTube({ client: () => ({ id: 'i', secret: 's' }), tokens: () => tokens, save: (t) => { tokens = t; } }, g.endpoints);
    db.updateSettings({ onboarded: true, about: 'x' });
    engine = new Engine(d);
    await engine.kick();
    expect(lost.youtube).toBe(1);
  });
  it('notices a video that was deleted on YouTube', async () => {
    await start({ mode: 'auto' });
    g.state.videos.delete('vid2');
    await advanceTo(db.videos()[1].publishAt! + HOUR);
    expect(db.videos()[1].status).toBe('failed');
  });
  it('does not repeat an earlier idea', async () => {
    ideas = ['Glass squid lanterns ocean', 'Glass squid lanterns ocean', 'Volcano plumbing explained marbles', ...IDEAS.slice(2)];
    await start({ mode: 'auto' });
    expect(db.videos().slice(0, 2).map((v) => v.brief.title)).toEqual(['Glass squid lanterns ocean', 'Volcano plumbing explained marbles']);
    expect(prompts.hermes.some((p) => p.includes('Too close to something already made'))).toBe(true);
  });
  it('stops at once when paused and continues later', async () => {
    const d = deps();
    let release = () => {};
    d.claude = { ...d.claude, produce: (o) => new Promise((_, no) => { o.onSession('s1'); o.signal.addEventListener('abort', () => no(new Error('Stopped'))); release = () => {}; }) };
    db.updateSettings({ onboarded: true, about: 'x' });
    engine = new Engine(d);
    const p = engine.kick();
    while (engine.status().phase !== 'producing') await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 30));
    engine.pause(true);
    await p; release();
    expect(engine.status().phase).toBe('paused');
    expect(db.videos()[0]).toMatchObject({ status: 'producing', attempts: 0, sessionId: 's1' });
  });
});
