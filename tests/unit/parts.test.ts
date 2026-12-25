import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { frameFacts, measureFacts, numberFacts, proven } from '../../src/main/agents/evidence';
import { Db } from '../../src/main/db';
import { KeptLibrary, offers } from '../../src/main/keep';
import { forgetPost, readLibrary, refreshLibrary } from '../../src/main/library';
import { Messenger, parseCommand, type Inbound, type News, type Saved } from '../../src/main/messenger';
import { Power, type Abilities, type PowerSystem } from '../../src/main/power';
import { ProgressMeter } from '../../src/main/progress';
import { addReferences } from '../../src/main/references';
import { channelIn, channelsIn, usualLength, YouTube, type Tokens } from '../../src/main/youtube';
import type { EngineStatus, Video, Piece, Role } from '../../src/shared/types';
import { startGoogle } from '../mocks/google.mjs';

const MIN = 60_000;
const HOUR = 60 * MIN;
const fresh = () => mkdtempSync(join(tmpdir(), 'hydrogen-parts-'));

describe('honest ratings', () => {
  it('turns descriptions, measurements and numbers into facts with labels', () => {
    expect(frameFacts('Intro\nF1: A red fish.\n**F2:** Text "GO" in white.\n- X1: Frame 2: the text is cut off.\nF3 nothing').map((f) => f.label)).toEqual(['F1', 'F2', 'X1', 'F3']);
    expect(measureFacts({ seconds: 40, cuts: 3, frozen: 2, silent: 0, black: 0, loudness: -16 }).map((f) => f.text)[1]).toContain('3 times, about every 10 seconds');
    expect(measureFacts({ seconds: 40, cuts: 0, frozen: 0, silent: 0, black: 0, loudness: null }).at(-1)!.text).toContain('no sound');
    const n = numberFacts({ views: 900, likes: 3, comments: 1, averageViewPercentage: 40 }, { views: 300 }, [[0, 1], [.2, .5], [.4, .48], [.6, .3]]);
    expect(n[0].text).toBe("YouTube: 900 views. The channel's middle video of this kind has 300.");
    expect(n.at(-2)!.text).toContain('50 of 100 viewers left between 0% and 20%');
    expect(numberFacts(null, {})).toEqual([]);
  });
  it('throws away every remark that nothing backs up', () => {
    const facts = [{ label: 'F1', text: 'Frame 1: A red fish.' }];
    expect(proven([{ text: ' Good fish ', proof: ['f1', 'F1'] }, { text: 'Bad music', proof: [] }, { text: 'Bad voice', proof: ['F9'] }], facts)).toEqual([{ text: 'Good fish', proof: 'Frame 1: A red fish.' }]);
  });
});

describe('things to use again', () => {
  it('takes only what was chosen, without links or backups, and copies it into new videos', () => {
    const [video, next, lib] = [fresh(), fresh(), join(fresh(), 'kept')];
    const secret = join(fresh(), 'secret.txt');
    writeFileSync(secret, 'x');
    for (const n of ['Robo Cat', 'tree', 'empty']) mkdirSync(join(video, 'keep', n), { recursive: true });
    writeFileSync(join(video, 'keep', 'Robo Cat', 'cat.blend'), 'cat'); writeFileSync(join(video, 'keep', 'Robo Cat', 'cat.blend1'), 'old'); writeFileSync(join(video, 'keep', 'Robo Cat', 'about.txt'), 'A cat.');
    symlinkSync(secret, join(video, 'keep', 'Robo Cat', 'link.txt'));
    writeFileSync(join(video, 'keep', 'tree', 'tree.blend'), 'tree'); writeFileSync(join(video, 'keep', 'empty', 'about.txt'), 'Nothing.');
    expect(offers(video).map((o) => o.id)).toEqual(['robo-cat', 'tree']);
    const db = new Db(join(fresh(), 'a.db'));
    const k = new KeptLibrary(lib, db);
    expect(k.take(video, ['Robo Cat'], 'v1')).toMatchObject([{ id: 'robo-cat', about: 'A cat.', files: ['about.txt', 'cat.blend'] }]);
    expect(existsSync(join(lib, 'robo-cat', 'link.txt'))).toBe(false);
    expect(existsSync(join(lib, 'robo-cat', 'cat.blend1'))).toBe(false);
    k.give(next);
    writeFileSync(join(next, 'kept', 'robo-cat', 'cat.blend'), 'damaged');
    expect(readFileSync(join(lib, 'robo-cat', 'cat.blend'), 'utf8')).toBe('cat');
    writeFileSync(join(next, 'scene.py'), "hk.use('robo-cat')");
    k.used(next);
    expect(k.list()[0].uses).toBe(1);
    k.remove('../..');
    expect(existsSync(lib)).toBe(true);
    k.remove('robo-cat');
    expect(k.list()).toEqual([]);
  });
});

describe('nudges', () => {
  it('last as long as the owner wants', () => {
    const db = new Db(join(fresh(), 'a.db'));
    const once = db.addNudge('once', 1);
    const always = db.addNudge('always', null);
    const old = db.addNudge('from 1.1');
    for (let i = 0; i < 40; i++) db.useNudges(db.nudges().map((n) => n.id), `v${i}`);
    expect(db.nudges().map((n) => n.id)).toEqual([always.id]);
    expect([once.videos, old.videos]).toEqual([1, undefined]);
  });
  it('find the channel that is named, and nothing else', () => {
    for (const [text, want] of [
      ['Like https://www.youtube.com/@Kurz_gesagt/videos', '@Kurz_gesagt'], ['like @some.one.', '@some.one'], ['https://youtube.com/channel/UCsXVk37bltHxD1rDPwtNM8Q', 'UCsXVk37bltHxD1rDPwtNM8Q'], ['youtube.com/c/Vox', '@Vox'],
      ['https://www.youtube.com/watch?v=abc', null], ['write to me@example.com', null], ['More cats', null],
    ] as const) expect(channelIn(text), text).toBe(want);
  });
});

describe('channels to feel like', () => {
  it('finds every channel in a pasted list and says what is not one', () => {
    const id = 'UCsXVk37bltHxD1rDPwtNM8Q';
    expect(channelsIn(`https://www.youtube.com/@Kurz_gesagt/videos, @some.one.\nyoutube.com/channel/${id}?x=1 ${id} (https://m.youtube.com/c/Vox) https://youtube.com/user/old
      https://www.youtube.com/watch?app=desktop&v=dQw4w9WgXcQ https://youtu.be/abcdefghijk?si=1 https://youtube.com/shorts/ABCDEFGHIJK @%E6%97%A5%E6%9C%AC%E8%AA%9E`)).toEqual({
      found: ['@Kurz_gesagt', '@some.one', id, '@Vox', 'user:old', 'video:dQw4w9WgXcQ', 'video:abcdefghijk', 'video:ABCDEFGHIJK', '@日本語'], unclear: [],
    });
    expect(channelsIn('MrBeast https://vimeo.com/123 https://youtube.com/feed/you me@example.com')).toEqual({ found: [], unclear: ['MrBeast', 'https://vimeo.com/123', 'https://youtube.com/feed/you', 'me@example.com'] });
  });
  it('tells the lengths of Shorts and videos apart', () => {
    expect(usualLength([30, 40, 50])).toBe('40 seconds');
    expect(usualLength([600, 610, 660, 30])).toBe('30 seconds for its short ones, 10 minutes for the others');
    expect(usualLength([600, 620, 640, 660, 700, 720, 30])).toBe('11 minutes');
    expect(usualLength([])).toBe('unknown');
  });
  it('adds the ones YouTube knows, once each, up to the limit', async () => {
    const db = new Db(join(fresh(), 'a.db'));
    db.set('channel', { id: 'own' });
    const youtube = { connected: true, find: async (w: string) => (w === '@nobody' ? null : { id: w === '@same' ? '@one' : w.slice(w === '@own' ? 1 : 0), title: w, avatar: '' }) };
    await expect(addReferences(db, youtube, 'just words')).rejects.toThrow('Paste a link');
    await expect(addReferences(db, { ...youtube, connected: false }, '@one')).rejects.toThrow('Connect YouTube first');
    expect(await addReferences(db, youtube, '@one @same @nobody hello')).toEqual({ missed: ['hello', '@nobody'] });
    expect(db.references().map((r) => r.title)).toEqual(['@one']);
    await expect(addReferences(db, youtube, '@own')).rejects.toThrow('this channel itself');
    await expect(addReferences(db, youtube, '@two @three @four @five @six @seven')).rejects.toThrow('6 channels are the most');
    expect(db.references()).toHaveLength(6);
    db.removeReference('@one');
    db.updateReference('@one', { title: 'gone' });
    expect(db.references()).toHaveLength(5);
  });
});

describe('time left', () => {
  const video = (o: Partial<Video> = {}): Video => ({
    id: 'v1', status: 'producing', format: 'video', title: 'T', dir: fresh(), sessionId: null, feedback: null, youtubeId: null, uploadUrl: null, publishAt: null, publishedAt: null, details: null, critique: null,
    brief: { title: 'T', format: 'video', hook: 'hhhhh', premise: 'pppppppppp', beats: ['a', 'b', 'c', 'd'], style: 'sssss', targetSeconds: 60, whyItShouldWork: '' }, reviewed: [], attempts: 0, error: null, createdAt: 1, updatedAt: 1, making: { step: 'scenes', team: true, pieces: [], inspection: null }, ...o,
  });
  const status = (phase: EngineStatus['phase'], text = ''): EngineStatus => ({ phase, text, until: null });

  it('starts with a guess, then counts down, and stands still while nothing happens', () => {
    let t = 1_000_000;
    const db = new Db(join(fresh(), 'a.db'), () => t);
    const m = new ProgressMeter(db, () => t);
    const v = video({ making: { step: 'scenes', team: true, inspection: null, pieces: ['a', 'b', 'c', 'd'].map((id) => ({ id, role: 'scene' as const, needs: [], name: id, seconds: 15, task: '', state: 'waiting' as const, sessionId: null, via: null })) } });
    db.saveVideo(v);
    expect(m.read(status('producing'), 'auto')).toMatchObject({ left: expect.any(Number), known: 0, spent: 0, running: true });
    const seen: number[] = [];
    for (const s of v.making!.pieces) {
      for (let i = 0; i < 20; i++) { t += MIN; m.read(status('producing'), 'auto'); }
      s.state = 'done';
      db.saveVideo(v);
      seen.push(m.read(status('producing'), 'auto')!.left!);
    }
    expect(seen.every((x) => x > 0)).toBe(true);
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeLessThan(seen[i - 1] * 1.02);
    expect(seen[3]).toBeLessThan(seen[0] * .7);
    const before = m.read(status('waiting', 'Limit'), 'auto')!.left;
    t += 5 * HOUR;
    m.read(status('waiting', 'Limit'), 'auto');
    expect(m.read(status('producing'), 'auto')!.left).toBeCloseTo(before!, -4);
    // The next one starts with what this one taught.
    v.status = 'publishing'; db.saveVideo(v);
    m.read(status('publishing'), 'auto');
    v.status = 'published'; db.saveVideo(v);
    db.saveVideo(video({ id: 'v2', status: 'producing' }));
    const next = m.read(status('producing'), 'auto')!.left!;
    expect(next).toBeGreaterThan(30 * MIN);
    expect(next).toBeLessThan(3 * HOUR);
  });

  it('shows who is on the team and what each of them does', () => {
    const db = new Db(join(fresh(), 'a.db'));
    const piece = (id: string, role: Role, state: Piece['state'], more: Partial<Piece> = {}): Piece => ({ id, role, state, name: id, seconds: 15, task: '', needs: [], sessionId: null, via: null, ...more });
    const v = video({ making: { step: 'scenes', team: true, inspection: null, pieces: [
      piece('Voice', 'voice', 'done'), piece('Squid', 'model', 'working'), piece('Dark', 'scene', 'waiting', { needs: ['Squid'] }), piece('Light', 'scene', 'ready'), piece('End', 'scene', 'ready', { problem: 'Broken' }), piece('Sound', 'sound', 'working'),
    ] } });
    db.saveVideo(v);
    db.addActivity('claude', 'Supervisor: Looking at scene.mp4', 'v1');
    db.addActivity('claude', 'Squid: Writing squid.py', 'v1');
    db.addActivity('claude', 'Squid: Running squid.py in Blender', 'v1');
    db.addActivity('claude', 'Light: Editing picture and sound', 'v1');
    const m = new ProgressMeter(db);
    const p = m.read(status('producing', 'Claude is directing 2 specialists'), 'auto')!;
    expect(p.crew.map((c) => c.text)).toEqual(['Looking at scene.mp4', 'Finished', 'Running squid.py in Blender', 'Waits for Squid', 'With the supervisor', 'Needs help', 'Reading the task']);
    expect(p.steps.filter((s) => s.state === 'active').map((s) => s.id)).toEqual(['animation', 'sound']);
    expect(p.steps.find((s) => s.id === 'scenes')).toMatchObject({ name: 'Plan', percent: 100, detail: '6 pieces' });
    expect(p.steps.find((s) => s.id === 'edit')).toMatchObject({ state: 'waiting', percent: 0 });
    expect(p.steps.find((s) => s.id === 'sound')!.percent).toBeGreaterThan(40);
    v.status = 'describing'; db.saveVideo(v);
    expect(m.read(status('describing'), 'auto')!.crew).toEqual([]);
    // A video that 1.2 was in the middle of.
    db.saveVideo(video({ making: { step: 'scenes', team: true, inspection: null, scenes: [] } as unknown as Video['making'] }));
    expect(m.read(status('producing'), 'auto')!.crew).toEqual([]);
  });

  it('shows the revision and the inspection as steps', () => {
    const db = new Db(join(fresh(), 'a.db'));
    const m = new ProgressMeter(db);
    const v = video({ making: { step: 'inspect', team: true, pieces: [], inspection: null } });
    db.saveVideo(v);
    const p = m.read(status('producing', 'Hermes is inspecting the video'), 'auto')!;
    expect(p.steps.map((s) => s.id)).toEqual(['idea', 'scenes', 'animation', 'sound', 'edit', 'revision', 'inspection', 'title', 'upload']);
    expect(p.steps.find((s) => s.state === 'active')?.id).toBe('inspection');
    expect(p.percent).toBeGreaterThan(70);
  });
});

describe('the power button', () => {
  let now: number; let next: number | null; let working: boolean; let idle: number; let can: Abilities; let busy: 'no' | 'background' | 'yes'; let log: string[]; let wakeUp: () => void; let on: boolean; let alarmFails: boolean; let anyway: boolean;
  let power: Power;
  beforeEach(() => {
    vi.useFakeTimers();
    now = 1e12; next = now + 8 * HOUR; working = false; idle = 3600; busy = 'no'; log = []; on = true; alarmFails = false; anyway = false; wakeUp = () => {};
    can = { sleep: true, modern: false, wakeTimers: 'on' };
    const system: PowerSystem = {
      abilities: async () => can, busy: async () => busy, allowWake: async () => { can = { ...can, wakeTimers: 'on' }; },
      sleep: (modern) => { log.push(modern ? 'screen off' : 'sleep'); return new Promise((r) => { wakeUp = r; }); },
      alarm: async (at) => { if (alarmFails) throw new Error('refused'); log.push(at === null ? 'no alarm' : `alarm ${(at - now) / MIN}`); },
    };
    power = new Power({ system, on: () => on, anyway: () => anyway, working: () => working, next: () => next, idle: () => idle, say: async (t) => { log.push(t); }, changed: () => {}, now: () => now });
  });
  afterEach(() => { vi.useRealTimers(); });
  const pass = async (minutes: number) => { for (let i = 0; i < minutes * 6; i++) { now += 10_000; void power.tick(); await vi.advanceTimersByTimeAsync(1); } };

  it('sleeps when all is done and wakes a minute before the next work', async () => {
    await pass(3);
    expect(log).toEqual(['soon', 'alarm 478', 'sleep', 'sleep'].map((x) => (x.startsWith('alarm') ? expect.stringMatching(/^alarm 47\d/) : x)));
    now = next!;
    await power.woke();
    expect(log.at(-1)).toBe('awake');
    // It stays up for a moment, and then as long as there is work.
    log = []; working = true;
    await pass(30);
    expect(log).toEqual([]);
  });

  it.each([
    ['someone uses the computer', () => { idle = 20; }], ['Hydrogen works', () => { working = true; }], ['someone may be watching a film', () => { busy = 'yes'; }], ['the next work is close', () => { next = now + 10 * MIN; }],
    ['it could not wake up again', () => { can.wakeTimers = 'off'; }], ['it cannot sleep', () => { can.sleep = false; }], ['the button is off', () => { on = false; }], ['no alarm can be set', () => { alarmFails = true; }],
  ])('stays awake while %s', async (_n, arrange) => {
    arrange();
    for (let i = 0; i < 24; i++) { now += 10_000; await power.tick().catch(() => {}); if (next! - now < 0) break; }
    expect(log).not.toContain('sleep');
    expect(log).not.toContain('screen off');
  });

  it('stops the countdown when the mouse moves or the owner says so', async () => {
    await pass(1);
    expect(power.status().sleepAt).not.toBeNull();
    idle = 1;
    await pass(.2);
    expect(power.status().sleepAt).toBeNull();
    idle = 3600;
    await pass(1);
    power.stayAwake();
    log = [];
    await pass(50);
    expect(log).toEqual([]);
  });

  it('sleeps without an alarm when nothing is planned, and turns the screen off on newer laptops', async () => {
    next = null; can = { sleep: false, modern: true, wakeTimers: 'on' };
    await pass(3);
    expect(log).toEqual(['soon', 'no alarm', 'sleep', 'screen off']);
    wakeUp();
  });

  it('says that another program kept it awake, until it has slept', async () => {
    busy = 'yes';
    await pass(3);
    expect(log).toEqual([]);
    const held = power.status().held!;
    expect(held.background).toBe(false);
    expect(now - held.at).toBeLessThan(2 * MIN);
    idle = 1; // The owner is back and wants to know why the computer is still on.
    await pass(3);
    expect(power.status().held).toEqual(held);
    idle = 3600; busy = 'no';
    await pass(4);
    expect(log).toContain('sleep');
    expect(power.status().held).toBeNull();
  });

  it('gives a program in the background half an hour, because some never stop asking', async () => {
    busy = 'background'; idle = 10 * 60;
    await pass(5);
    expect(log).toEqual([]);
    expect(power.status().held).toMatchObject({ background: true });
    idle = 30 * 60;
    await pass(4);
    expect(log).toContain('sleep');
    expect(power.status().held).toBeNull();
  });

  it('sleeps although another program is busy when the owner wants that, but not while Hydrogen works or someone is there', async () => {
    busy = 'yes'; anyway = true; working = true;
    await pass(3);
    working = false; idle = 20;
    await pass(3);
    expect(log).toEqual([]);
    idle = 3600;
    await pass(3);
    expect(log).toContain('sleep');
    expect(power.status().held).toBeNull();
  });

  it('can be allowed to wake', async () => {
    can.wakeTimers = 'off';
    await power.look();
    expect(power.status()).toMatchObject({ wakeBlocked: true, problem: null });
    await power.allowWake();
    expect(power.status().wakeBlocked).toBe(false);
  });
});

describe('messages from the owner', () => {
  it('understands clear answers and guesses at nothing', () => {
    expect(parseCommand('Approve')).toEqual({ type: 'approve', n: null });
    expect(parseCommand('approve 2')).toEqual({ type: 'approve', n: 2 });
    // A yes in the middle of a conversation can mean anything. It only publishes when that was the question.
    expect(parseCommand('yes')).toBeNull();
    expect(parseCommand('yes 2', true)).toEqual({ type: 'approve', n: 2 });
    expect(parseCommand('change 2: make it faster\nplease')).toEqual({ type: 'change', n: 2, text: 'make it faster\nplease' });
    expect(parseCommand('Change: 3 cats instead')).toEqual({ type: 'change', n: null, text: '3 cats instead' });
    expect(parseCommand('/status')).toEqual({ type: 'status' });
    for (const t of ['yes but not today', 'I do not approve', 'discard the intro', 'change the rhythm to daily', 'no', '']) expect(parseCommand(t), t).toBeNull();
  });

  it('are only taken from the one who knew the code', async () => {
    let saved: Saved | null = { platform: 'telegram', token: 't', extra: '', owner: { user: '42', chat: '42', name: 'Sam' } };
    const heard: string[] = [];
    const m = new Messenger({ hermes: () => null, home: fresh(), load: () => saved, save: (s) => { saved = s; }, outbox: { get: () => [], set: () => {} }, heard: async (t) => { heard.push(t); return null; }, changed: () => {} });
    const say = (o: Partial<Inbound>) => m.take({ platform: 'telegram', chat: '42', kind: 'dm', user: '42', name: 'Sam', text: 'approve', at: 1, ...o });
    await say({});
    await say({ user: '7', chat: '7', text: 'discard' });
    await say({ kind: 'group', chat: '-5', text: 'discard' });
    await say({ platform: 'discord', text: 'discard' });
    expect(heard).toEqual(['approve']);
    await expect(m.connect('telegram', 'hello', '')).rejects.toThrow('bot token');
    await expect(m.connect('slack', 'xoxb-1234', '')).rejects.toThrow('app token');
  });
});

describe('news for the owner', () => {
  it('waits for a connection, keeps its order, and leaves old news out', async () => {
    let box: News[] = [{ text: 'very old', picture: null, at: Date.now() - 13 * HOUR, tries: 0 }];
    const m = new Messenger({ hermes: () => null, home: fresh(), load: () => ({ platform: 'telegram', token: 't', extra: '', owner: { user: '1', chat: '1', name: 'Sam' } }), save: () => {}, outbox: { get: () => box, set: (n) => { box = n; } }, heard: async () => null, changed: () => {} });
    const sent: string[] = [];
    let online = false;
    m.send = async (text) => { if (!online) throw new Error('offline'); sent.push(text); };
    m.tell('one');
    m.tell('two');
    await vi.waitFor(() => expect(box[0]).toMatchObject({ text: 'one', tries: 2 }));
    expect(sent).toEqual([]);
    online = true;
    m.tell('three');
    await vi.waitFor(() => expect(box).toEqual([]));
    expect(sent).toEqual(['one', 'two', 'three']);
  });
});

describe('deleting a posted video', () => {
  it('removes it from YouTube and from every list', async () => {
    const g = await startGoogle();
    try {
      let tokens: Tokens | null = { access: 'a', refresh: 'r', expires: 9e15 };
      const y = new YouTube({ client: () => ({ id: 'i', secret: 's' }), tokens: () => tokens, save: (t) => { tokens = t; } }, g.endpoints);
      const db = new Db(join(fresh(), 'a.db'));
      g.state.others = ['aaaaa', 'bbbbb'].map((id) => ({ id, title: id, views: 5, at: Date.now() - 48 * HOUR }));
      await refreshLibrary(db, y);
      expect(readLibrary(db)).toHaveLength(2);
      await y.deleteVideo('aaaaa');
      forgetPost(db, 'aaaaa');
      expect(g.state.deleted).toEqual(['aaaaa']);
      expect(readLibrary(db).map((i) => i.youtubeId)).toEqual(['bbbbb']);
      await y.deleteVideo('aaaaa'); // Gone already is as good as deleted.
    } finally { g.close(); }
  });
});
