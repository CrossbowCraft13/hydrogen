import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProduceOptions } from '../../src/main/agents/claude';
import { DownError, LimitError } from '../../src/main/agents/errors';
import { Db } from '../../src/main/db';
import { Engine, type EngineDeps } from '../../src/main/engine';
import { KeptLibrary } from '../../src/main/keep';
import { Router } from '../../src/main/providers/router';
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
  ff('-f', 'lavfi', '-i', 'gradients=s=1280x720:r=24:d=31:speed=.05', '-f', 'lavfi', '-i', 'sine=f=330:d=31', '-af', 'volume=2', '-preset', 'ultrafast', '-shortest', good);
  ff('-f', 'lavfi', '-i', 'gradients=s=1280x720:r=24:d=31:speed=.05', '-preset', 'ultrafast', silent);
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
let team: number;
let secrets: Map<string, string>;
let router: Router;
let inspection: { verdict: 'publish' | 'fix'; note: string; problems: string[] };
let rating: Record<string, unknown>;
/** What Claude does instead of making files, for tests about teams and helpers. */
let works: ((o: ProduceOptions) => Promise<void> | void) | null;
let looks: string;
let lookFails: Error | null;
/** What Claude was asked about pictures. */
let asked: string[];
let reviewRatings: unknown[];
/** What Claude Code says about the plan when it is asked, and how often it was. */
let planUntil: number | null;
let planAsked: boolean[];
/** What would go to the owner's phone, if they want it. */
let told: string[];
let limits: [number, string | null][];

function deps(): EngineDeps {
  let tokens: Tokens | null = { access: 'a', refresh: 'r', expires: 9e15 };
  return {
    router, kept: new KeptLibrary(join(root, 'kept', String(now), db.get<string>('kept-dir') ?? 'a'), db, () => now), team: () => team, renders: 2, cores: 8, keyRefused: () => {},
    db, now: () => now, videosDir: join(root, 'videos'), kit: 'resources/hydrogen_kit.py', region: 'US', channelName: () => 'Deep Things', blocked: () => null, changed: () => {},
    checkPlan: async (fresh) => { planAsked.push(fresh); if (planUntil && planUntil > now) router.limited('claude', planUntil); },
    signedOut: () => { lost.claude++; }, youtubeLost: () => { lost.youtube++; }, tell: (key, text) => { told.push(`${key}: ${text}`); }, limited: (until, backup) => { limits.push([until, backup]); },
    youtube: new YouTube({ client: () => ({ id: 'i', secret: 's' }), tokens: () => tokens, save: (t) => { tokens = t; } }, g.endpoints),
    studio: async () => ({ blender: 'b', filmcraft: 'f', media: { ffmpeg: real.ffmpeg!, ffprobe: real.ffprobe! }, encoders: ['libx264'], gpu: false, craft: () => [{ id: 'effectcraft', command: 'x', args: [] }] }),
    hermes: {
      writeSoul: () => {},
      ask: async (prompt: string, schema: any, o: any) => {
        prompts.hermes.push(prompt);
        if (hermesFails) throw hermesFails;
        if (prompt.startsWith('Decide')) return schema.parse({ title: ideas.shift(), format: 'video', hook: 'A light blinks on', premise: `A story of ${ideas.length} ${Math.random().toString(36)} ${'x'.repeat(12)}`, beats: ['a', 'b'], style: 'dark and glowing', targetSeconds: 50, whyItShouldWork: 'curiosity' });
        if (prompt.startsWith('The video is finished')) { expect(prompt).toContain('A squid in the dark.'); return schema.parse({ title: `${/Working title: (.*)/.exec(prompt)![1]}!`, description: 'All about it.', tags: ['sea'], categoryId: '27', realisticSyntheticContent: false }); }
        if (prompt.startsWith('Study')) return schema.parse({ lessons: [{ text: `Lesson ${prompts.hermes.length}`, evidence: 'one video' }], retireLessonIds: [], ratings: reviewRatings, strategy: { postsPerWeek: 7, bestHour: 18, focus: 'Sea', formatMix: 'videos' }, tellTheOwner: tellOwner });
        if (prompt.startsWith('Take a quick look')) return schema.parse(inspection);
        return schema.parse(rating);
      },
    },
    claude: {
      look: async (image: string, question: string) => { expect(existsSync(image)).toBe(true); asked.push(question); if (lookFails) throw lookFails; return looks; },
      produce: async (o) => { prompts.claude.push(o.prompt); if (!o.sessionId) o.onSession(`s${prompts.claude.length}`); if (works) await works(o); else makes(prompts.claude.length, o.job.dir); return 'Done.'; },
    },
  };
}

const make = (dir: string, src = good) => { copyFileSync(src, join(dir, 'final.mp4')); copyFileSync(thumb, join(dir, 'thumbnail.png')); writeFileSync(join(dir, 'clip.mov'), 'big'); };
const start = (s: Partial<Settings> = {}) => { db.updateSettings({ onboarded: true, about: 'The deep sea', ...s }); engine = new Engine(deps()); return engine.kick(); };
const advanceTo = async (t: number) => { now = t; await engine.kick(); };
const idle = async () => { while ((engine as any).busy) await new Promise((r) => setTimeout(r, 20)); };

/** The next video without the wait for the results of the last one, for tests about something else. */
const second = async () => {
  expect(engine.startNext()).toBeNull();
  await idle();
  // A busy computer can cut off a request to the stand-in for YouTube. The engine goes on with the upload after a pause.
  for (let n = 0; n < 3 && db.videos('publishing').length && engine.status().phase === 'waiting'; n++) await advanceTo(engine.status().until!);
};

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
  team = 1;
  works = null;
  lookFails = null;
  asked = [];
  reviewRatings = [];
  planUntil = null;
  planAsked = [];
  [told, limits] = [[], []];
  looks = 'F1: A squid in the dark.\nF2: The squid lights up.\nX1: Frame 5 is empty.';
  inspection = { verdict: 'publish', note: 'It looks good.', problems: [] };
  rating = {
    score: 6, keep: [], look: null, didWell: [{ text: 'Strong colour', proof: ['F2'] }],
    didNotDoWell: [{ text: 'Light the subject from the side', proof: ['F1', 'X1'] }, { text: 'The music was boring', proof: ['F40'] }, { text: 'The voice was flat', proof: [] }],
  };
  secrets = new Map();
  router = new Router({ settings: () => db.settings(), get: (k) => db.get(k), set: (k, v) => db.set(k, v), secret: (k) => secrets.get(k) ?? null, setSecret: (k, v) => { if (v) secrets.set(k, v); else secrets.delete(k); }, claudeReady: () => true, changed: () => {}, now: () => now });
});
/** The first instructions for each video, without revisions and fixes. */
const briefs = () => prompts.claude.filter((p) => p.startsWith('You are the animator'));
afterEach(() => { engine.stop(); g.close(); });

describe('the owner steps in', () => {
  it('gives up a video in the making and goes on with another idea', async () => {
    let first = '';
    works = async (o) => {
      if (first) { make(o.job.dir); return; }
      first = db.videos('producing')[0].id;
      engine.drop(first);
      await new Promise((_, no) => { if (o.signal?.aborted) no(new Error('Stopped')); o.signal?.addEventListener('abort', () => no(new Error('Stopped'))); });
    };
    await start();
    expect(db.video(first)).toMatchObject({ status: 'discarded', attempts: 0 });
    expect(db.videos('awaiting_approval').map((v) => v.id)).not.toContain(first);
    expect(db.videos('awaiting_approval')).toHaveLength(1);
    expect(() => engine.drop(first)).toThrow('not in the making');
  });

  it('gives up a video while everything is paused', async () => {
    works = () => { engine.pause(true); throw new Error('Stopped'); };
    await start();
    await idle();
    const v = db.videos('producing')[0];
    engine.drop(v.id);
    await idle();
    expect(db.video(v.id)?.status).toBe('discarded');
    expect(engine.status().phase).toBe('paused');
  });

  it('changes the title of a waiting video without publishing it', async () => {
    await start();
    const v = db.videos('awaiting_approval')[0];
    engine.edit(v.id, { title: 'A better title' });
    expect(db.video(v.id)).toMatchObject({ status: 'awaiting_approval', title: 'A better title', details: { title: 'A better title', description: 'All about it.' } });
    engine.approve(v.id);
    await idle();
    expect(g.state.videos.get('vid1').snippet.title).toBe('A better title');
  });
});

describe('automatic mode', () => {
  it('publishes the first video at once, and begins the next when Hermes has learned from two days of results', async () => {
    await start({ mode: 'auto' });
    const out = now;
    expect(db.videos()).toHaveLength(1);
    expect(db.videos()[0].critique?.basis).toBe('frames'); // Rated right away, but nothing is begun because of it.
    expect(engine.status()).toMatchObject({ phase: 'idle', until: out + 48 * HOUR });
    expect(engine.nextWork()).toBe(out + 48 * HOUR);
    await advanceTo(out + 48 * HOUR - 1);
    expect(db.videos()).toHaveLength(1);
    await advanceTo(out + 48 * HOUR);
    const asked = prompts.hermes.map((p) => p.split(' ')[0]);
    expect(asked.indexOf('Study')).toBeGreaterThan(0);
    expect(asked.lastIndexOf('Decide')).toBeGreaterThan(asked.indexOf('Study'));
    const [a, b] = db.videos();
    expect(a).toMatchObject({ status: 'published', youtubeId: 'vid1' });
    expect(a.critique?.score).toBe(6);
    expect(b.status).toBe('scheduled');
    expect(b.publishAt).toBeGreaterThan(now);
    expect(new Date(b.publishAt!).getHours()).toBe(18);
    expect(g.state.videos.get('vid1').status.privacyStatus).toBe('public');
    expect(g.state.videos.get('vid2').status).toMatchObject({ privacyStatus: 'private', publishAt: new Date(b.publishAt!).toISOString() });
    expect(g.state.thumbnails).toEqual(['vid1', 'vid2']);
    expect(engine.status()).toMatchObject({ phase: 'idle', until: b.publishAt });
    // Hermes' note on the first animation reaches Claude with the second brief, with what it rests on.
    expect(briefs()[0]).not.toContain('Light the subject from the side');
    expect(briefs()[1]).toContain('Light the subject from the side (Frame 1: A squid in the dark. Seen in the frames: Frame 5 is empty.)');
    expect(briefs()[1]).toContain('Strong colour');
    // Remarks without a true fact behind them are gone.
    expect(a.critique).toMatchObject({ basis: 'frames', strengths: [{ text: 'Strong colour' }], improvements: [{ text: 'Light the subject from the side' }] });
    expect(briefs()[1]).not.toMatch(/music was boring|voice was flat/);
    expect(existsSync(join(a.dir, 'final.mp4'))).toBe(true);
    expect(existsSync(join(a.dir, 'clip.mov'))).toBe(false);
    // The first video went out at once, so there was no upload to wait for.
    expect(told.map((t) => t.split(':')[0])).toEqual(['tellPlanned', 'tellResults', 'tellPlanned', 'tellUploaded']);
    expect(told[1]).toMatch(/^tellResults: "[^"]+": \d+ views, .*\.\nLearned: Lesson \d+$/);
    expect(told[3]).toMatch(/^tellUploaded: Uploaded "[^"]+"\. It goes public \w+, Dec \d+, 6:00 PM\.$/);
  });

  it('does not wait for results when the owner chose to post daily', async () => {
    await start({ mode: 'auto', postsPerWeek: 7 });
    expect(db.videos().map((v) => v.status)).toEqual(['published', 'scheduled']);
  });

  it('starts the next video early only when the owner says so, and once', async () => {
    db.updateSettings({ paused: true });
    await start({ mode: 'auto' });
    expect(engine.startNext()).toBe('Hydrogen is paused.');
    engine.pause(false);
    await idle();
    expect(db.videos()).toHaveLength(1);
    await second();
    expect(db.videos().map((v) => v.status)).toEqual(['published', 'scheduled']);
    expect(engine.startNext()).toMatch(/is ready and goes out first\.$/);
    await advanceTo(db.videos()[1].publishAt! + 10 * 60_000);
    expect(db.videos('published')).toHaveLength(2);
    // The second one's results are waited for again.
    expect(db.videos()).toHaveLength(2);
    planUntil = now + 5 * HOUR;
    router.limited('claude', planUntil);
    expect(engine.startNext()).toBe('The usage limit of your AI is reached.');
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
    expect(prompts.claude.at(-1)).toContain('Make the ending faster');
    expect(prompts.claude).toHaveLength(3); // Made, revised once, changed once.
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

describe('other AIs', () => {
  const connect = () => { db.set('ai:custom', { url: 'http://127.0.0.1:9', auto: 'model-a', sees: { 'model-a': true } }); };
  it('lets the backup take over at the limit, and goes back when it resets', async () => {
    connect();
    let limited = true;
    const used: string[] = [];
    works = (o) => { used.push(o.via.id); if (o.via.id === 'claude' && limited) throw new LimitError(now + 5 * HOUR); make(o.job.dir); };
    await start({ backups: ['custom'] });
    expect(used).toEqual(['claude', 'custom', 'custom']); // Tried, then made and revised by the backup.
    expect(db.videos()[0].status).toBe('awaiting_approval');
    expect(db.videos()[0].attempts).toBe(0);
    expect(limits).toEqual([[now + 5 * HOUR, router.pick('claude')!.name]]);
    limited = false;
    now += 6 * HOUR;
    engine.discard(db.videos()[0].id);
    await idle();
    expect(used.slice(3)).toEqual(['claude', 'claude']);
  });
  it('sleeps through a limit instead when the owner wants the power button to come first', async () => {
    connect();
    works = (o) => { if (o.via.id === 'claude') throw new LimitError(now + 5 * HOUR); make(o.job.dir); };
    await start({ backups: ['custom'], powerControl: true, backupKeepsAwake: false });
    expect(engine.status()).toMatchObject({ phase: 'waiting', until: now + 5 * HOUR });
    expect(engine.nextWork()).toBe(now + 5 * HOUR);
    expect(limits).toEqual([[now + 5 * HOUR, null]]);
  });
  it('starts a fresh conversation when another AI continues', async () => {
    connect();
    const sessions: (string | null)[] = [];
    let first = true;
    works = (o) => { sessions.push(o.sessionId); if (first) { first = false; throw new LimitError(now + 5 * HOUR); } make(o.job.dir); };
    await start({ backups: ['custom'] });
    expect(sessions).toEqual([null, null, 's2']);
    expect(prompts.claude[1]).toContain('You were interrupted');
    expect(prompts.claude[1]).toContain('You are the animator');
  });
});

describe('several backups', () => {
  const connect = (...ids: string[]) => { for (const id of ids) { db.set(`ai:${id}`, { url: 'http://127.0.0.1:9', auto: 'model-a', sees: { 'model-a': true } }); secrets.set(`aiKey:${id}`, 'k'); } };
  it('stops a backup in the middle of its work when the Claude plan has room again', async () => {
    connect('deepai');
    const used: string[] = [];
    let begun = () => {};
    const working = new Promise<void>((r) => { begun = r; });
    let long = true;
    works = async (o) => {
      used.push(o.via.id);
      if (o.via.id === 'deepai' && long) { long = false; begun(); await new Promise((_, no) => o.signal.addEventListener('abort', () => no(new Error('Stopped')))); }
      make(o.job.dir);
    };
    router.limited('claude', now + 5 * HOUR);
    planUntil = now + 5 * HOUR;
    const run = start({ backups: ['deepai'] });
    await working;
    expect(engine.away).toBe(true);
    await engine.backToClaude();
    expect(used).toEqual(['deepai']); // Not before the limit has ended.
    now += 5 * HOUR;
    planUntil = now + 2 * HOUR; // The five hours are over, but the week is used up as well.
    await engine.backToClaude();
    expect(used).toEqual(['deepai']);
    now += 2 * HOUR;
    await engine.backToClaude();
    await run;
    expect(used).toEqual(['deepai', 'claude', 'claude']);
    expect(prompts.claude[1]).toContain('You were interrupted');
    expect(db.videos()[0]).toMatchObject({ status: 'awaiting_approval', attempts: 0 });
    expect(engine.away).toBe(false);
  });
  it('goes down the list when one does not answer, and never blames the video', async () => {
    connect('deepai', 'openai');
    const used: string[] = [];
    let broken = ['deepai', 'openai'];
    works = (o) => { used.push(o.via.id); if (broken.includes(o.via.id)) throw new DownError(o.via.id, o.via.name, null, 'it could not be reached'); make(o.job.dir); };
    router.limited('claude', now + 5 * HOUR);
    await start({ backups: ['deepai', 'openai'] });
    expect(used).toEqual(['deepai', 'openai']);
    expect(engine.status()).toMatchObject({ phase: 'waiting', until: now + HOUR / 4, text: 'OpenAI is not answering. Trying again' });
    expect(db.videos()[0].attempts).toBe(0);
    broken = ['deepai'];
    await advanceTo(engine.status().until!);
    expect(used.slice(2)).toEqual(['deepai', 'openai', 'openai']);
    expect(db.videos()[0]).toMatchObject({ status: 'awaiting_approval', attempts: 0 });
  });
  it('keeps the one backup of an older version', () => {
    db.set('settings', { onboarded: true, fallback: 'deepai' });
    expect(db.settings()).toMatchObject({ backups: ['deepai'] });
    expect(db.settings()).not.toHaveProperty('fallback');
    expect(db.updateSettings({ backups: [] }).backups).toEqual([]);
  });
});

describe('a used up Claude plan', () => {
  it('is noticed before anything is begun, and work starts when it is refreshed', async () => {
    planUntil = now + 30 * HOUR; // The owner used it up elsewhere, so no agent ever reported a limit.
    await start();
    expect(engine.status()).toMatchObject({ phase: 'waiting', until: planUntil, text: 'Claude\'s usage limit is reached. Work continues' });
    expect(engine.nextWork()).toBe(planUntil);
    for (let h = 1; h < 30; h += 4) { await advanceTo(planUntil - h * HOUR); engine.wake(); await idle(); }
    expect(prompts).toEqual({ hermes: [], claude: [] });
    await advanceTo(planUntil);
    expect(db.videos()[0].status).toBe('awaiting_approval');
  });
  it('holds back the next video when the two days are over', async () => {
    await start({ mode: 'auto' });
    const asked = prompts.hermes.length;
    planUntil = now + 60 * HOUR;
    await advanceTo(now + 50 * HOUR);
    expect(engine.status()).toMatchObject({ phase: 'waiting', until: planUntil });
    expect(prompts.hermes).toHaveLength(asked);
    await advanceTo(planUntil);
    expect(db.videos()).toHaveLength(2);
  });
  it('takes the end of a limit from the plan when the error does not know it', async () => {
    works = () => { planUntil = now + 4 * HOUR; throw new LimitError(now + HOUR); };
    await start();
    expect(engine.status().until).toBe(now + 4 * HOUR);
    expect(planAsked.at(-1)).toBe(true);
  });
  it('is not cut short by the shorter limit of the backup', async () => {
    db.set('ai:custom', { url: 'http://127.0.0.1:9', auto: 'model-a', sees: { 'model-a': true } });
    const claude = now + 5 * HOUR;
    works = (o) => { throw new LimitError(o.via.id === 'claude' ? claude : now + HOUR); };
    await start({ backups: ['custom'] });
    expect(engine.status().until).toBe(now + HOUR);
    expect(router.limitedUntil('claude')).toBe(claude);
  });
  it('still lets a finished video go out', async () => {
    await start();
    const [v] = db.videos();
    db.set('waitUntil', now + 5 * HOUR); db.set('waitWhy', 'Limit'); db.set('waitForAi', true);
    router.limited('claude', now + 5 * HOUR);
    engine.approve(v.id);
    await idle();
    expect(db.video(v.id)!.status).toBe('published');
    expect(engine.status()).toMatchObject({ phase: 'waiting', until: now + 5 * HOUR });
  });
});

describe('nudges about other channels', () => {
  it('looks at the channel once and describes it for as long as the nudge lasts', async () => {
    g.state.known.set('@tinyworlds', ['How ants sleep', 'A castle in a cup', 'Rain, but slow']);
    db.addNudge('Make it look like @tinyworlds', null);
    looks = 'A squid in the dark. Soft paper cut-outs in warm light.';
    await start({ mode: 'auto' });
    await second();
    const plans = prompts.hermes.filter((p) => p.startsWith('Decide'));
    expect(plans).toHaveLength(2);
    for (const p of plans) { expect(p).toContain('Soft paper cut-outs in warm light. Usual length: 31 seconds.'); expect(p).toContain('(for every video from now on)'); }
    expect(db.activity(200).filter((a) => a.text.startsWith('Looked at how'))).toHaveLength(1);
    expect(db.nudges()).toHaveLength(1);
  });
  it('goes by the words alone when the channel does not exist', async () => {
    db.addNudge('Like @nobodyhere please', 1);
    await start();
    expect(db.videos()[0].status).toBe('awaiting_approval');
    expect(db.activity(200).some((a) => a.text.includes('@nobodyhere was not found'))).toBe(true);
    expect(db.nudges()).toHaveLength(0);
  });
});

describe('channels to feel like', () => {
  const add = (id = '@tinyworlds') => { g.state.known.set(id, ['How ants sleep', 'A castle in a cup', 'Rain, but slow']); db.addReference({ id, title: id.slice(1), avatar: '' }); };

  it('looks at one once, and has it guide the plan, Claude, the title and the look', async () => {
    add();
    db.set('look', 'Neon on black.');
    looks = 'F1: Soft paper cut-outs in warm light.\nF2: A squid in the dark.';
    rating.look = 'Paper in warm light.';
    await start({ mode: 'auto' });
    await second();
    const plans = prompts.hermes.filter((p) => p.startsWith('Decide'));
    expect(plans).toHaveLength(2);
    for (const p of plans) { expect(p).toContain('- tinyworlds: F1: Soft paper cut-outs in warm light. F2: A squid in the dark. Usual length: 31 seconds.'); expect(p).toContain('"Rain, but slow", "A castle in a cup"'); }
    expect(plans[0]).toContain('move it toward them');
    expect(briefs()[0]).toContain('# The feel the owner wants');
    expect(briefs()[0]).toContain('Soft paper cut-outs');
    expect(briefs()[0]).not.toContain('How ants sleep');
    expect(prompts.hermes.find((p) => p.startsWith('The video is finished'))).toContain('- tinyworlds: "Rain, but slow"');
    expect(asked.filter((q) => q.startsWith('Each row of this picture'))).toHaveLength(1);
    expect(db.get('look')).toBe('Paper in warm light.');
    expect(db.references()[0].problem).toBeUndefined();
  });

  it('goes by the preview pictures when there are none from inside the videos', async () => {
    g.state.noFrames = true;
    add();
    await start();
    expect(asked.some((q) => q.startsWith('This picture shows the preview pictures of the most watched'))).toBe(true);
    expect(db.references()[0].feel?.looks).toContain('squid');
  });

  it('does not look at any on a used up plan', async () => {
    add();
    planUntil = now + 5 * HOUR;
    await start();
    expect(asked).toHaveLength(0);
    expect(engine.status()).toMatchObject({ phase: 'waiting', until: planUntil });
    await advanceTo(planUntil);
    expect(db.references()[0].feel).toBeDefined();
  });

  it('leaves a video alone that was planned before', async () => {
    await start();
    expect(db.videos()[0].status).toBe('awaiting_approval');
    add();
    await engine.kick(); // Looked at while the video waits for the owner.
    expect(db.references()[0].feel).toBeDefined();
    engine.requestChanges(db.videos()[0].id, 'Faster');
    await idle();
    expect(prompts.claude.some((p) => p.includes('The feel the owner wants'))).toBe(false);
  });

  it('plans without one that cannot be looked at, and tries again later', async () => {
    db.addReference({ id: 'UCgone', title: 'Gone', avatar: '' });
    await start();
    expect(db.videos()[0].status).toBe('awaiting_approval');
    expect(db.references()[0].problem?.text).toContain('no public videos');
    expect(prompts.hermes[0]).not.toContain('Gone');
    const tries = () => db.activity(200).filter((a) => a.text.startsWith('Gone could not')).length;
    await engine.kick();
    expect(tries()).toBe(1);
    await advanceTo(now + 7 * HOUR);
    expect(tries()).toBe(2);
  });

  it('waits for the limit to end instead of giving up', async () => {
    add();
    lookFails = new LimitError(now + 5 * HOUR);
    await start();
    expect(engine.status().phase).toBe('waiting');
    expect(db.references()[0].problem).toBeUndefined();
    expect(prompts.hermes).toHaveLength(0);
    lookFails = null;
    await advanceTo(now + 5 * HOUR + 60_000);
    expect(db.references()[0].feel).toBeDefined();
    expect(prompts.hermes[0]).toContain('tinyworlds');
  });
});

describe('the revision, the inspection and what is kept', () => {
  it('is sent back by Hermes once and never again', async () => {
    inspection = { verdict: 'fix', note: 'The text is cut off.', problems: ['The title at the start is cut off.'] };
    await start();
    expect(prompts.claude).toHaveLength(3);
    expect(prompts.claude[1]).toContain('revise it once');
    expect(prompts.claude[2]).toContain('The title at the start is cut off.');
    expect(prompts.hermes.filter((p) => p.startsWith('Take a quick look'))).toHaveLength(1);
    expect(db.videos()[0].status).toBe('awaiting_approval');
  });
  it('brings the good version back when a revision breaks it', async () => {
    works = (o) => { if (prompts.claude.length === 1) make(o.job.dir); else writeFileSync(join(o.job.dir, 'final.mp4'), 'broken'); };
    await start();
    const [v] = db.videos();
    expect(v.status).toBe('awaiting_approval');
    expect(statSync(join(v.dir, 'final.mp4')).size).toBe(statSync(good).size);
    expect(db.activity(200).some((a) => a.text.includes('the version before it is used'))).toBe(true);
  });
  it('keeps what Hermes finds good and hands it to the next video, with the look', async () => {
    works = (o) => { make(o.job.dir); for (const n of ['lantern-squid', 'ugly rock']) { mkdirSync(join(o.job.dir, 'keep', n), { recursive: true }); writeFileSync(join(o.job.dir, 'keep', n, 'x.blend'), n); writeFileSync(join(o.job.dir, 'keep', n, 'about.txt'), `A ${n}, 2 m long.`); } };
    rating = { ...rating, keep: ['lantern squid', 'something invented'], look: 'Dark water, glowing outlines.' };
    await start({ mode: 'auto' });
    await second();
    const [, b] = db.videos();
    expect(b.kept).toEqual(['lantern-squid']);
    expect(prompts.hermes.filter((p) => p.startsWith('Decide'))[1]).toMatch(/Dark water, glowing outlines\.[\s\S]*lantern-squid: A lantern-squid, 2 m long\./);
    expect(briefs()[1]).toContain('kept/lantern-squid: A lantern-squid, 2 m long. Files: about.txt, x.blend');
    expect(briefs()[1]).toContain('Dark water, glowing outlines.');
  });
  it('rates again when YouTube has numbers, and only by those', async () => {
    await start({ mode: 'auto' });
    reviewRatings = [{ video: 1, score: 9, didWell: [{ text: 'People stay to the end', proof: ['V1N2'] }], didNotDoWell: [{ text: 'It should have dogs', proof: ['V7N1'] }] }];
    await advanceTo(now + 49 * HOUR);
    const a = db.videos('published')[0];
    expect(a.critique).toMatchObject({ basis: 'results', score: 9, improvements: [] });
    expect((a.critique!.strengths[0] as { proof: string }).proof).toMatch(/^YouTube: Viewers watched 47\.5%/);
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
    await second();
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
    await second();
    g.state.videos.delete('vid2');
    await advanceTo(db.videos()[1].publishAt! + HOUR);
    expect(db.videos()[1].status).toBe('failed');
  });
  it('does not repeat an earlier idea', async () => {
    ideas = ['Glass squid lanterns ocean', 'Glass squid lanterns ocean', 'Volcano plumbing explained marbles', ...IDEAS.slice(2)];
    await start({ mode: 'auto' });
    await second();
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
