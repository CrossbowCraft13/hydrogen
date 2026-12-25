import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Db } from '../../src/main/db';
import { compare, readLibrary, refreshLibrary, velocity } from '../../src/main/library';
import { LiveLog, toolNode, watchClaude, watchHermes, watchYouTube } from '../../src/main/live';
import { describeTool } from '../../src/main/agents/claude';
import * as P from '../../src/main/agents/prompts';
import { making, ProgressMeter, stepOf, usedIn } from '../../src/main/progress';
import { FIRST, Registry } from '../../src/main/registry';
import { FrameCounter, Notes, readNotes } from '../../src/main/studio/notes';
import { Updater, type UpdateSource } from '../../src/main/updater';
import { YouTube, type Tokens } from '../../src/main/youtube';
import type { EngineStatus, LibraryItem, Video } from '../../src/shared/types';
import { startGoogle } from '../mocks/google.mjs';

const HOUR = 3_600_000;
const fresh = () => mkdtempSync(join(tmpdir(), 'hydrogen-round-'));
const video = (o: Partial<Video> = {}): Video => ({
  id: 'v1', status: 'producing', format: 'short', title: 'T', dir: '', sessionId: null, feedback: null, youtubeId: null, uploadUrl: null, publishAt: null, publishedAt: null, details: null, critique: null,
  brief: { title: 'T', format: 'short', hook: 'hhhhh', premise: 'pppppppppp', beats: ['a', 'b', 'c', 'd'], style: 'sssss', targetSeconds: 40, whyItShouldWork: '' }, reviewed: [], attempts: 0, error: null, createdAt: 1, updatedAt: 1, ...o,
});

describe('channels', () => {
  let db: Db; let r: Registry; let root: string;
  beforeEach(() => { root = fresh(); db = new Db(join(root, 'hydrogen.db')); r = new Registry(root, db); });

  it('keeps a 1.0.0 setup in place as the first channel', () => {
    const old = new DatabaseSync(join(root, 'old.db'));
    old.exec("CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE videos (id TEXT PRIMARY KEY, status TEXT NOT NULL, created_at INTEGER NOT NULL, data TEXT NOT NULL)");
    old.prepare('INSERT INTO kv VALUES (?, ?)').run('settings', JSON.stringify({ onboarded: true, accent: 'teal', mode: 'auto', about: 'Deep sea' }));
    old.prepare('INSERT INTO videos VALUES (?, ?, ?, ?)').run('v1', 'published', 1, JSON.stringify(video({ status: 'published' })));
    old.close();
    const now = new Db(join(root, 'old.db'));
    expect(now.settings()).toMatchObject({ onboarded: true, skin: 'aurora', mode: 'auto', about: 'Deep sea', view: 'simple', liveBackground: true, glass: false, autoUpdate: true });
    expect(now.videos('published')).toHaveLength(1);
    expect(now.nudges()).toEqual([]);
    const reg = new Registry(root, now);
    expect(reg.ids()).toEqual([FIRST]);
    expect(reg.dir(FIRST)).toBe(root);
  });

  it('turns the old color and background into the closest theme, once', () => {
    const skin = (saved: object) => { db.set('settings', saved); return db.settings().skin; };
    expect(skin({ accent: 'violet', background: 'neon' })).toBe('cosmos');
    expect(skin({ accent: 'blue', background: 'neon' })).toBe('neon');
    expect(skin({ accent: 'blue', background: 'plain' })).toBe('hydrogen');
    expect(skin({ accent: 'ember' })).toBe('ember');
    db.updateSettings({ skin: 'ocean' });
    expect(db.settings().skin).toBe('ocean');
    expect(db.settings()).not.toHaveProperty('accent');
    expect(skin({})).toBe('hydrogen');
  });

  it('adds, selects and removes, and never removes the last one', () => {
    const id = r.add();
    expect(r.active()).toBe(id);
    expect(r.dir(id)).toBe(join(root, 'channels', id));
    r.select(FIRST);
    expect(r.active()).toBe(FIRST);
    r.select('nonsense');
    expect(r.active()).toBe(FIRST);
    r.remove(FIRST, 'UC1');
    expect(r.ids()).toEqual([id]);
    expect(r.active()).toBe(id);
    expect(() => r.remove(id, null)).toThrow('at least one');
  });

  it('brings a removed channel back in the place of the new one', () => {
    const a = r.add();
    r.remove(a, 'UC2');
    const b = r.add();
    expect(r.earlier('UC9')).toBeNull();
    expect(r.earlier('UC2')).toBe(a);
    r.bringBack(a, b);
    expect(r.ids()).toEqual([FIRST, a]);
    expect(r.active()).toBe(a);
    expect(r.earlier('UC2')).toBeNull();
  });
});

describe('nudges', () => {
  it('steer three plans and then end', () => {
    const db = new Db(join(fresh(), 'a.db'));
    const n = db.addNudge('More jellyfish');
    const input = { settings: db.settings(), strategy: null, videos: [], lessons: [], trends: [], now: 0, rejected: [], references: [], look: null, kept: [] };
    expect(P.planPrompt({ ...input, nudges: [n] })).toContain('- (for this and the next 2) More jellyfish');
    expect(P.planPrompt({ ...input, nudges: [] })).not.toContain('nudge');
    db.useNudges([n.id], 'v1'); db.useNudges([n.id], 'v2');
    const late = db.addNudge('Shorter titles');
    expect(db.nudges()[0].videoIds).toEqual(['v1', 'v2']);
    db.useNudges([n.id, late.id], 'v3');
    expect(db.nudges().map((x) => x.text)).toEqual(['Shorter titles']);
    db.removeNudge(late.id);
    expect(db.nudges()).toEqual([]);
  });
});

describe('the live view', () => {
  it('knows which program each of Claude\'s tools is', () => {
    const of = (name: string, input = {}) => toolNode(describeTool(name, input)!);
    expect(of('mcp__hydrogen__blender', { script: 'a.py' })).toBe('blender');
    expect(of('mcp__hydrogen__narrate')).toBe('filmcraft');
    for (const t of ['find', 'fetch']) expect(of(`mcp__hydrogen__${t}_footage`)).toBe('ytdlp');
    expect(of('mcp__hydrogen__ffmpeg')).toBe('ffmpeg');
    expect(of('mcp__hydrogen__check_final')).toBe('ffmpeg');
    expect(of('Write', { file_path: '/x/a.py' })).toBe('files');
    expect(of('mcp__effectcraft__render')).toBe('effectcraft');
  });

  it('watches without changing results or errors', async () => {
    let t = 0;
    const live = new LiveLog(() => {}, () => t);
    const seen: string[] = [];
    const claude = watchClaude({ look: async () => 'words', produce: async (o: any) => {
      o.onActivity('Running a.py in Blender'); t += 500;
      expect(live.view([]).active.map((c) => c.to)).toEqual(['claude', 'blender']);
      o.onActivity('Recording narration');
      expect(live.view([]).active.map((c) => c.to)).toEqual(['claude', 'filmcraft']);
      throw new Error('broke');
    } } as any, live, 'main');
    await expect(claude.produce({ onActivity: (x: string) => seen.push(x) } as any)).rejects.toThrow('broke');
    expect(seen).toEqual(['Running a.py in Blender', 'Recording narration']);
    expect(await claude.look('', '')).toBe('words');
    const hermes = watchHermes({ ask: async () => ({ ok: 1 }), writeSoul: () => {} } as any, live, 'main');
    expect(await hermes.ask('Decide the next video and', null as any)).toEqual({ ok: 1 });
    const v = live.view([{ id: 'claude', name: 'Claude', ready: true }, { id: 'blender', name: 'Blender', ready: true }]);
    expect(v.active).toEqual([]);
    expect(v.nodes[0]).toMatchObject({ calls: 3, failed: 1 });
    expect(v.nodes[1]).toMatchObject({ calls: 1, failed: 0, averageMs: 500 });
    expect(v.recent[0]).toMatchObject({ from: 'hermes', to: 'claude', text: 'Choosing the next video', ok: true });
  });
});

describe('the team in the live view', () => {
  it('shows the supervisor handing out work, who uses which program, and the report', async () => {
    let t = 0;
    const live = new LiveLog(() => {}, () => ++t);
    const during: string[] = [];
    const claude = watchClaude({ produce: async (o: any) => {
      o.onActivity('EffectCraft did not start');
      o.onActivity('Working in EffectCraft');
      during.push(...live.view([]).active.map((c) => `${c.from} > ${c.to}`));
      return 'The scene is ready. It has three parts.';
    } } as any, live, 'main');
    await claude.produce({ onActivity: () => {}, folder: 'scenes/the-light', job: { dir: '/videos/one', part: 'the-light', role: 'scene' } } as any);
    expect(during).toEqual(['claude > crew:one:the-light', 'crew:one:the-light > effectcraft']);
    const v = live.view([{ id: 'effectcraft', name: 'EffectCraft', ready: true }]);
    expect(v.active).toEqual([]);
    expect(v.nodes[0]).toMatchObject({ calls: 2, failed: 1 });
    expect(v.recent[0]).toMatchObject({ from: 'crew:one:the-light', to: 'claude', text: 'Report: The scene is ready.' });
  });

  it('shows Hermes with the analytics while it studies them, and what it passes on', async () => {
    const live = new LiveLog(() => {});
    let during: string[] = [];
    const hermes = watchHermes({ ask: async () => { during = live.view([]).active.map((c) => `${c.from} > ${c.to}`); return { lessons: [{ text: 'Start with a light.' }] }; }, writeSoul: () => {} } as any, live, 'main');
    await hermes.ask('Study the results of', null as any);
    expect(during).toEqual(['hydrogen > hermes', 'hermes > analytics', 'hermes > claude']);
    expect(live.view([]).recent[0]).toMatchObject({ from: 'hermes', to: 'claude', text: 'Learned: Start with a light.' });

    let studying = true;
    const y = watchYouTube({ channelDays: async () => [] } as any, live, 'main', () => studying);
    await y.channelDays(30);
    studying = false;
    await y.channelDays(30);
    expect(live.view([]).recent.slice(0, 2).map((c) => `${c.from} > ${c.to}`)).toEqual(['hydrogen > analytics', 'hermes > analytics']);
  });

  it('counts the programs of a video from its own activity', () => {
    const at = (text: string) => ({ at: 0, text });
    expect(usedIn(['The light: Working in EffectCraft', 'Glass fish: Running fish.py in Blender', 'The end: Working in EffectCraft', 'Sound: SoundCraft did not start', 'Supervisor: Writing plan.json'].map(at)))
      .toEqual([{ id: 'effectcraft', times: 2 }, { id: 'blender', times: 1 }]);
  });
});

describe('progress', () => {
  const lines = (...text: string[]) => text.map((x, i) => ({ at: i, text: x }));

  it('sorts Claude\'s work into steps', () => {
    expect(stepOf('Writing scene.py', false)).toBe('scenes');
    expect(stepOf('Writing notes.md', false)).toBeNull();
    expect(stepOf('Looking at a.png', false)).toBe('animation');
    expect(stepOf('Looking at final.mp4', true)).toBe('edit');
    expect(stepOf('Working in SoundCraft', false)).toBe('sound');
  });

  it('counts frames once real renders start, and estimates before that', () => {
    const work = lines('Writing a.py', 'Running a.py in Blender');
    const early = making(video(), work, { renders: { 'a.py': { done: 1, total: 300 } }, encoding: null });
    expect(early.parts.animation).toMatchObject({ estimate: true });
    const later = making(video(), work, { renders: { 'a.py': { done: 300, total: 300 }, 'b.py': { done: 300, total: 300 } }, encoding: null });
    expect(later.parts.animation).toMatchObject({ estimate: false, percent: 50, detail: '600 of about 1,200 frames' });
    expect(later.at).toBe('animation');
    expect(later.parts.edit.percent).toBe(0);
    const end = making(video(), [...work, ...lines('Editing picture and sound')], { renders: {}, encoding: { file: 'final.mp4', seconds: 20 } });
    expect(end.parts.edit).toMatchObject({ percent: 65, detail: 'Final video, 50% written' });
    const checking = making(video(), [...work, ...lines('Editing picture and sound', 'Checking the finished video')], { renders: {}, encoding: null });
    expect(['scenes', 'animation', 'sound'].map((id) => checking.parts[id].percent)).toEqual([100, 100, 100]);
    expect(checking.parts.edit.percent).toBeLessThan(100);
  });

  it('starts over only for what a change touches', () => {
    const p = making(video(), lines('Writing a.py', 'Finished the video', 'Editing picture and sound'), { renders: { 'a.py': { done: 1200, total: 1200 } }, encoding: null });
    expect(p.parts.animation.percent).toBe(100);
    expect(p.parts.edit.percent).toBeLessThan(30);
    expect(p.at).toBe('edit');
  });

  it('never goes back, and goes from idea to upload', () => {
    let t = 1000;
    const db = new Db(join(fresh(), 'a.db'), () => t);
    const m = new ProgressMeter(db, () => t);
    const at = (phase: EngineStatus['phase'], text = '') => m.read({ phase, text, until: null }, 'auto');
    expect(at('idle')).toBeNull();
    const seen: number[] = [];
    const note = (p: ReturnType<typeof at>) => { seen.push(p!.percent); return p!; };
    note(at('planning')); t += 30_000;
    expect(note(at('planning')).steps[0]).toMatchObject({ who: 'hermes', state: 'active', estimate: true });
    const v = video({ dir: fresh() });
    db.saveVideo(v);
    db.addActivity('claude', 'Writing a.py', 'v1');
    const p = note(at('producing'));
    expect(p.steps.map((s) => s.id)).toEqual(['idea', 'scenes', 'animation', 'sound', 'edit', 'title', 'upload']);
    expect(p.steps[0]).toMatchObject({ percent: 100, state: 'done' });
    expect(p.steps[1]).toMatchObject({ state: 'active', who: 'claude' });
    expect(m.read({ phase: 'producing', text: '', until: null }, 'manual')!.steps.map((s) => s.id)).toContain('approval');
    db.addActivity('claude', 'Running a.py in Blender', 'v1');
    note(at('producing'));
    v.status = 'describing'; db.saveVideo(v);
    note(at('describing')); t += 60_000; note(at('describing'));
    v.status = 'publishing'; db.saveVideo(v);
    expect(note(at('publishing', 'Uploading to YouTube, 40%')).steps.at(-1)).toMatchObject({ percent: 40, estimate: false });
    expect([...seen].sort((a, b) => a - b)).toEqual(seen);
    expect(seen.at(-1)).toBeGreaterThan(90);
    expect(db.get('usual:planning')).toBe(30_000);
    v.status = 'published'; db.saveVideo(v);
    expect(at('learning', 'Hermes is rating the video')).toMatchObject({ videoId: null, steps: [{ id: 'learn' }] });
  });

  it('counts frames from Blender\'s log', () => {
    const dir = fresh();
    const notes = new Notes(dir);
    const f = new FrameCounter(notes, 'a.py');
    f.read('hydrogen_kit: CYCLES on CPU, 1080x1920, 60 frames');
    for (let i = 1; i <= 60; i++) { f.read(`Fra:${i} Mem:9M | Sample 1`); f.read(`Fra:${i} Mem:9M | Sample 2`); }
    f.end();
    const again = new FrameCounter(notes, 'a.py'); again.read('Fra:4 Mem:9M'); again.end(); // A test still afterwards does not undo the render.
    expect(readNotes(dir).renders).toEqual({ 'a.py': { done: 60, total: 60 } });
    notes.encoding('final.mp4', 'out_time_us=2500000');
    expect(notes.now.encoding).toEqual({ file: 'final.mp4', seconds: 2.5 });
    notes.encoding('final.mp4', 'progress=end');
    expect(readNotes(dir).encoding).toBeNull();
    writeFileSync(join(dir, '.hydrogen', 'progress.json'), '{"rend'); // Read while it is being written.
    expect(readNotes(dir).renders).toEqual({});
  });
});

describe('the library', () => {
  let g: Awaited<ReturnType<typeof startGoogle>>;
  beforeEach(async () => { g = await startGoogle(); });
  afterEach(() => g.close());

  it('lists everything public on the channel, with numbers', async () => {
    const now = Date.now();
    g.state.others = Array.from({ length: 70 }, (_, i) => ({ id: `old${i}`, title: `Old ${i}`, views: 100 * (i + 1), at: now - (i + 2) * 24 * HOUR, duration: i % 2 ? 'PT45S' : 'PT5M', privacy: i === 0 ? 'private' : undefined }));
    let tokens: Tokens | null = { access: 'a', refresh: 'r', expires: 9e15 };
    const y = watchYouTube(new YouTube({ client: () => ({ id: 'i', secret: 's' }), tokens: () => tokens, save: (t) => { tokens = t; } }, g.endpoints), new LiveLog(() => {}), 'main');
    let clock = now;
    const db = new Db(join(fresh(), 'a.db'), () => clock);
    db.saveVideo(video({ status: 'published', youtubeId: 'mine', publishedAt: now - HOUR }));
    await refreshLibrary(db, y, clock);
    clock += 3 * HOUR;
    for (const o of g.state.others) o.views += 30;
    await refreshLibrary(db, y, clock);
    const all = readLibrary(db, clock);
    expect(all).toHaveLength(70); // 69 public ones, and the one published just now.
    expect(all.find((i) => i.youtubeId === 'mine')).toMatchObject({ videoId: 'v1', format: 'short' });
    expect(all.some((i) => i.youtubeId === 'old0')).toBe(false);
    const x = all.find((i) => i.youtubeId === 'old1')!;
    expect(x).toMatchObject({ format: 'short', viewsPerHour: 10, recent: true, videoId: null });
    expect(x.metrics).toMatchObject({ views: 230, averageViewPercentage: 47.5 });
    expect(x.score).toBeGreaterThanOrEqual(0);
    expect(x.score).toBeLessThanOrEqual(100);
  });

  it('scores against the channel, and says nothing when there is too little', () => {
    const item = (id: string, views: number, o: Partial<LibraryItem> = {}): LibraryItem => ({ youtubeId: id, videoId: null, title: id, format: 'video', publishedAt: 0, seconds: 1, thumbnail: '', metrics: { views, likes: 1, comments: 0 }, history: [], viewsPerHour: 0, recent: false, engagement: null, timesUsual: null, score: null, ...o });
    expect(compare([item('a', 1), item('b', 2)], HOUR * 48).every((i) => i.score === null && i.timesUsual === null)).toBe(true);
    const [a, b, c, s] = compare([item('a', 100), item('b', 200), item('c', 900), item('s', 5, { format: 'short' })], HOUR * 48);
    expect([a.score, b.score, c.score, s.score]).toEqual([0, 50, 100, null]);
    expect(c.timesUsual).toBe(4.5);
    expect(velocity([], 0, HOUR)).toEqual({ viewsPerHour: 0, recent: false });
    expect(velocity([{ at: 10 * HOUR, views: 50 }], 0, 10 * HOUR)).toEqual({ viewsPerHour: 5, recent: false });
  });
});

describe('updates', () => {
  function setup(automatic = true) {
    const on = new Map<string, (x?: any) => void>();
    const source = { autoDownload: false, autoInstallOnAppQuit: true, on: (e: string, f: any) => on.set(e, f), checkForUpdates: vi.fn(async () => {}), quitAndInstall: vi.fn() } satisfies UpdateSource;
    const s = { automatic, quiet: false, now: 5 * HOUR, before: 0 };
    const u = new Updater({ version: '1.1.0', source, automatic: () => s.automatic, quiet: () => s.quiet, beforeInstall: () => { s.before++; }, changed: () => {}, now: () => s.now });
    return { u, on, source, s };
  }

  it('downloads by itself and waits for a quiet moment', () => {
    const { u, on, source, s } = setup();
    u.tick();
    expect(source.checkForUpdates).toHaveBeenCalledTimes(1);
    on.get('update-available')!({ version: '1.2.0' });
    on.get('download-progress')!({ percent: 50 });
    expect(u.status()).toMatchObject({ phase: 'downloading', next: '1.2.0', progress: .5 });
    on.get('update-downloaded')!({ version: '1.2.0' });
    u.tick();
    expect(source.quitAndInstall).not.toHaveBeenCalled();
    s.quiet = true;
    u.tick();
    expect(s.before).toBe(1);
    expect(source.quitAndInstall).toHaveBeenCalledWith(true, true);
  });

  it('checks every four hours, and not at all when switched off', () => {
    const { u, on, source, s } = setup();
    u.tick(); on.get('update-not-available')!();
    s.now += HOUR; u.tick();
    expect(source.checkForUpdates).toHaveBeenCalledTimes(1);
    s.now += 3 * HOUR; u.tick();
    expect(source.checkForUpdates).toHaveBeenCalledTimes(2);
    const off = setup(false);
    off.u.tick();
    expect(off.source.checkForUpdates).not.toHaveBeenCalled();
    off.on.get('update-downloaded')!({ version: '2' }); off.s.quiet = true; off.u.tick();
    expect(off.source.quitAndInstall).not.toHaveBeenCalled();
  });

  it('explains a failed check and tries again later', async () => {
    const { u, source, s } = setup();
    source.checkForUpdates.mockRejectedValueOnce(new Error('net::ERR_INTERNET_DISCONNECTED'));
    await u.check();
    expect(u.status()).toMatchObject({ phase: 'error', message: 'GitHub could not be reached.' });
    s.now += 4 * HOUR; u.tick();
    expect(source.checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it('is published where the app looks', () => {
    const { build } = JSON.parse(readFileSync('package.json', 'utf8'));
    expect(build.publish).toEqual({ provider: 'github', owner: 'CrossbowCraft13', repo: 'hydrogen' });
  });
});
