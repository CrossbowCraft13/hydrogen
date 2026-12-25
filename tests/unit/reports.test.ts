import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Channel } from '../../src/main/chat';
import { Db } from '../../src/main/db';
import { dailySummary, newsOf, Reporter } from '../../src/main/reports';
import { amountOf, amountSettings, NEWS } from '../../src/shared/news';
import { DEFAULT_SETTINGS, type EngineStatus, type Settings, type Video, type VideoStatus } from '../../src/shared/types';

const MIN = 60_000;
const HOUR = 60 * MIN;
const NOON = new Date(2026, 11, 24, 12, 0).getTime();
let now: number;
let settings: Settings;
let ready: boolean;
let told: string[];
let sent: string[];
let remembered: { text: string; asks: boolean }[];
let last: { hour: number; at: number } | null;
let r: Reporter;

beforeEach(() => {
  now = NOON;
  settings = { ...DEFAULT_SETTINGS };
  ready = true;
  [told, sent, remembered, last] = [[], [], [], null];
  r = new Reporter({
    settings: () => settings, ready: () => ready, tell: (t) => { told.push(t); }, send: async (t) => { sent.push(t); }, remember: (text, asks) => { remembered.push({ text, asks }); },
    daily: () => 'Summary', last: { get: () => last, set: (v) => { last = v; } }, now: () => now,
  });
});

describe('how much Hermes writes', () => {
  it('starts with the normal amount, and each amount includes the one before', () => {
    expect(amountOf(DEFAULT_SETTINGS)).toBe('normal');
    const on = (a: 'little' | 'normal' | 'everything') => NEWS.filter((n) => amountSettings(a)[n.key]).map((n) => n.key);
    expect(on('little')).toEqual(['tellNeedsYou', 'tellProblems']);
    expect(on('normal')).toEqual(expect.arrayContaining(on('little')));
    expect(on('everything')).toHaveLength(NEWS.length);
    expect(amountOf({ ...DEFAULT_SETTINGS, tellSleep: false })).toBeNull();
  });

  it('sends only what was chosen, and nothing while nobody is connected', () => {
    r.say('tellPosted', 'out');
    r.say('tellPlanned', 'planned');
    settings.tellPosted = false;
    r.say('tellPosted', 'out again');
    settings.tellPlanned = true;
    ready = false;
    r.say('tellPlanned', 'planned again');
    expect(told).toEqual(['out']);
    expect(remembered).toEqual([{ text: 'out', asks: false }]);
  });

  it('knows which switch a notice belongs to', () => {
    expect(newsOf({ kind: 'info', title: 'Published', action: null })).toBe('tellPosted');
    expect(newsOf({ kind: 'action', title: 'A video is ready for you', action: { type: 'review', label: 'Review', videoId: 'x' } })).toBe('tellNeedsYou');
    expect(newsOf({ kind: 'decision', title: 'Three videos a week', action: null })).toBe('tellNeedsYou');
    expect(newsOf({ kind: 'info', title: 'Hydrogen was updated to 1.6.0', action: null })).toBe('tellUpdates');
    expect(newsOf({ kind: 'action', title: 'YouTube is disconnected', action: null })).toBe('tellProblems');
  });

  it('writes about a limit once for all channels, and again when the backup reaches its own', () => {
    settings.tellLimit = true;
    r.limit(now + HOUR, 'OpenRouter');
    r.limit(now + HOUR, 'OpenRouter');
    r.limit(now + 2 * HOUR, null);
    expect(told).toHaveLength(2);
    expect(told[0]).toContain('OpenRouter takes over');
    expect(told[1]).toContain('The work goes on Thu, Dec 24, 2:00 PM');
    now += 3 * HOUR;
    r.limit(now + HOUR, null);
    expect(told).toHaveLength(3);
  });
});

describe('the computer', () => {
  it('says that it sleeps before it does, and once that it is awake', async () => {
    await r.sleeping(new Date(2026, 11, 26, 9, 0).getTime(), false);
    expect(sent).toEqual([expect.stringContaining('goes to sleep now and wakes Sat, Dec 26, 9:00 AM')]);
    now += 45 * HOUR;
    r.awake();
    now += 5000;
    r.awake(); // Windows and the power control both report it.
    expect(told).toEqual(['The computer is awake again.']);
    expect(remembered).toEqual([]); // A video that waits for a yes can still get it.
  });

  it('keeps short naps to itself, but not the waking after them', async () => {
    await r.sleeping(now + 45 * MIN, true);
    now += 45 * MIN;
    r.awake();
    r.awake();
    expect([sent, told]).toEqual([[], []]);
    now += HOUR;
    r.awake();
    expect(told).toHaveLength(1);
  });

  it('says that it was turned on, and has a switch for each', async () => {
    r.turnedOn();
    r.awake();
    expect(told).toEqual(['The computer is on, and Hydrogen is running.']);
    settings.tellSleep = settings.tellWake = false;
    now += HOUR;
    await r.sleeping(null, false);
    r.awake();
    r.turnedOn();
    expect([sent.length, told.length]).toEqual([0, 1]);
  });
});

describe('the daily summary', () => {
  it('comes once a day at its hour, or later when the computer was asleep', () => {
    r.tick();
    settings.tellDaily = 9;
    r.tick(); // Chosen at noon, so it begins tomorrow.
    now = new Date(2026, 11, 25, 8, 59).getTime();
    r.tick();
    expect(told).toEqual([]);
    now += 2 * MIN;
    r.tick();
    r.tick();
    expect(told).toEqual(['Summary']);
    now = new Date(2026, 11, 26, 15, 30).getTime();
    r.tick();
    r.tick();
    expect(told).toHaveLength(2);
    settings.tellDaily = 14; // An earlier hour of the same day does not send another one.
    r.tick();
    expect(told).toHaveLength(2);
    settings.tellDaily = null;
    r.tick();
    expect(last).toBeNull();
  });

  it('names what went out, what waits and how the week was', () => {
    const channel = (name: string, status: EngineStatus, single = false) => ({ name, single, db: new Db(join(mkdtempSync(join(tmpdir(), 'hydrogen-reports-')), 'h.db'), () => now), engine: { status: () => status } }) as unknown as Channel;
    const video = (title: string, status: VideoStatus, more: Partial<Video> = {}) => ({ id: title, title, status, details: null, createdAt: now, publishAt: null, publishedAt: null, ...more }) as Video;
    const a = channel('Midnight Zone', { phase: 'idle', text: 'Hermes is waiting for the first results. The next video starts', until: NOON + HOUR });
    a.db.saveVideo(video('Glass squid', 'published', { publishedAt: now - 2 * HOUR }));
    a.db.saveVideo(video('Old one', 'published', { publishedAt: now - 90 * HOUR }));
    a.db.addMetrics('Glass squid', { views: 1200, likes: 1, comments: 0 });
    a.db.saveDays([{ date: '2026-12-22', views: 300, minutes: 90, subscribers: 4, revenue: null }]);
    const b = channel('Marbles', { phase: 'waiting', text: 'A video is waiting for your approval', until: null });
    b.db.saveVideo(video('Marble volcano', 'awaiting_approval'));
    const text = dailySummary([a, b, channel('Done', { phase: 'idle', text: 'Your video is done', until: null }, true)], now);
    expect(text).toContain('Midnight Zone\nPublished since yesterday: "Glass squid" (1200 views)\nNow: Hermes is waiting for the first results. The next video starts Thu, Dec 24, 1:00 PM\nLast 7 days: 300 views, 90 minutes watched, 4 new subscribers');
    expect(text).toContain('Marbles\nWaits for your yes: "Marble volcano"\nLast 7 days: nothing yet');
    expect(text).not.toMatch(/Old one|Done/);
  });
});
