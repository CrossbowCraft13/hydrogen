import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LimitError } from '../../src/main/agents/errors';
import { flagged, Moderator } from '../../src/main/comments';
import { Db } from '../../src/main/db';
import { CLAUDE_ROUTE } from '../../src/main/providers/router';
import { YouTube, type Comment, type Tokens } from '../../src/main/youtube';
import { startGoogle } from '../mocks/google.mjs';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const root = mkdtempSync(join(tmpdir(), 'hydrogen-comments-'));
let g: Awaited<ReturnType<typeof startGoogle>>;
let db: Db;
let now: number;
let m: Moderator;
let prompts: string[];
let fails: Error | null;
let limitedUntil: number;
let lost: number;
let tokens: Tokens | null;
let planAsked: number;
let whileJudging: (() => void) | null;

/** Flags every comment that says so itself, such as "[scam] text". */
const judge = (prompt: string) => ({ flagged: [...prompt.matchAll(/^\{"comment":(\d+),.*"text":"\[(scam|spam|abuse|rude)\] ([^"]+)"\}$/gm)].map((x) => ({ comment: Number(x[1]), kind: x[2], quote: x[3] })) });
let n = 0;
const say = (text: string, o: Record<string, unknown> = {}) => { const c = { id: `c${++n}`, videoId: 'vid1', author: `Viewer ${n}`, text, at: now, ...o }; g.state.comments.unshift(c as never); return c as any; };
const reply = (to: any, text: string, o: Record<string, unknown> = {}) => { const c = { id: `${to.id}.${++n}`, videoId: 'vid1', author: `Viewer ${n}`, text, at: now, ...o }; (to.replies ??= []).push(c); return c as any; };
const later = async (ms = 31 * MIN) => { now += ms; m.tick(); await (m as any).working; };
const state = (c: { id: string }) => db.comment(c.id)?.state;

beforeEach(async () => {
  g = await startGoogle();
  now = Date.now();
  db = new Db(join(mkdtempSync(join(root, 'db-')), 'h.db'), () => now);
  db.updateSettings({ onboarded: true, about: 'The deep sea' });
  [prompts, fails, limitedUntil, lost, planAsked, whileJudging] = [[], null, 0, 0, 0, null];
  tokens = { access: 'a', refresh: 'r', expires: 9e15 };
  m = new Moderator({
    db, now: () => now, youtube: new YouTube({ client: () => ({ id: 'i', secret: 's' }), tokens: () => tokens, save: (t) => { tokens = t; } }, g.endpoints),
    claude: { ask: async (prompt: string, schema: any) => { prompts.push(prompt); whileJudging?.(); if (fails) throw fails; return schema.parse(judge(prompt)); } },
    router: { pick: () => (limitedUntil > now ? null : { ...CLAUDE_ROUTE, effort: 'auto' }), limited: (_id: string, until: number) => { limitedUntil = until; }, nextFree: () => limitedUntil, explain: (_r: unknown, e: Error) => e } as never,
    checkPlan: async () => { planAsked++; }, channel: () => ({ id: 'UC1', title: 'Deep Things' }), titleOf: () => 'Glass squid', youtubeLost: () => { lost++; }, changed: () => {},
  });
});
afterEach(() => g.close());

describe('moderating comments', () => {
  it('hides what does not belong and leaves the rest', async () => {
    const [good, bad, worse] = [say('This is garbage, the voice is awful'), say('[scam] Write me on WhatsApp'), say('[abuse] I will find you')];
    await later();
    expect([good, bad, worse].map(state)).toEqual(['ok', 'hidden', 'hidden']);
    expect(g.state.moderated).toEqual([{ ids: expect.arrayContaining([bad.id, worse.id]), status: 'heldForReview' }]);
    expect(m.status()).toMatchObject({ read: 3, problem: null, busy: false });
    expect(m.status().hidden.map((c) => c.kind).sort()).toEqual(['abuse', 'scam']);
    expect(m.status().hidden.find((c) => c.id === bad.id)).toMatchObject({ author: bad.author, text: bad.text, proof: 'Write me on WhatsApp', state: 'hidden', videoId: 'vid1' });
    expect(db.activity()[0].text).toMatch(/^Hid 2 comments: /);
    expect(db.activity()[0].text).not.toContain('Viewer');
  });

  it('asks the AI only about what is new, every half hour', async () => {
    say('Lovely');
    await later();
    await later(10 * MIN);
    expect(g.state.reads).toBe(1);
    await later();
    expect(g.state.reads).toBe(2);
    expect(prompts).toHaveLength(1);
    say('More please');
    await later();
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).not.toContain('Lovely');
    expect(planAsked).toBe(2);
  });

  it('reads a comment again after it was edited', async () => {
    const c = say('Nice video');
    await later();
    Object.assign(c, { text: '[spam] Buy followers', updated: now });
    await later();
    expect(state(c)).toBe('hidden');
  });

  it('finds replies under older comments, also when there are many', async () => {
    const top = say('Who is the narrator?');
    for (let i = 0; i < 7; i++) reply(top, `Good question ${i}`);
    const buried = top.replies[0];
    buried.text = '[scam] I am the channel, claim your prize';
    await later();
    expect(state(buried)).toBe('hidden');
    expect(prompts[0]).toContain('"replyTo":"Who is the narrator?"');
    const next = reply(top, '[spam] Subscribe to me');
    await later();
    expect(state(next)).toBe('hidden');
    expect(prompts).toHaveLength(2);
  });

  it('never judges the channel itself, and starts with the last 30 days', async () => {
    const [mine, old] = [say('[spam] My new video is out', { authorId: 'UC1' }), say('[spam] Old advertising', { at: now - 40 * DAY })];
    await later();
    expect(prompts).toHaveLength(0);
    expect([mine, old].map(state)).toEqual([undefined, undefined]);
  });

  it('follows the choice of the owner', async () => {
    const [a, b] = [say('[rude] You idiot'), say('[abuse] I will hurt you')];
    db.updateSettings({ commentRules: 'spam' });
    await later();
    expect([a, b].map(state)).toEqual(['ok', 'ok']);
    db.updateSettings({ commentRules: 'strict' });
    const c = say('[rude] You idiot');
    await later();
    expect(state(c)).toBe('hidden');
  });

  it('does nothing while it is off, paused or for children', async () => {
    say('[spam] Buy this');
    for (const s of [{ moderateComments: false }, { moderateComments: true, paused: true }, { paused: false, madeForKids: true }]) { db.updateSettings(s); await later(); }
    expect(g.state.reads).toBe(0);
    await expect(m.check()).rejects.toThrow('not connected');
    db.updateSettings({ madeForKids: false });
    await m.check();
    expect(g.state.moderated).toHaveLength(1);
  });

  it('hides nothing once it is paused in the middle', async () => {
    const c = say('[spam] Buy this');
    whileJudging = () => db.updateSettings({ paused: true });
    await later();
    expect(state(c)).toBeUndefined();
    expect(g.state.moderated).toHaveLength(0);
    whileJudging = null;
    db.updateSettings({ paused: false });
    await later(MIN);
    expect(state(c)).toBe('hidden');
  });

  it('gives the owner the last word', async () => {
    const [a, b, c] = [say('[spam] One'), say('[spam] Two'), say('[spam] Three')];
    await later();
    await m.show(a.id);
    await m.remove(b.id);
    c.status = 'published'; // Allowed in YouTube Studio.
    a.updated = now + MIN;
    await later();
    expect([a, b, c].map(state)).toEqual(['public', 'removed', 'public']);
    expect([a.status, b.status, c.status]).toEqual(['published', 'rejected', 'published']);
    expect(m.status().hidden.map((x) => x.id).sort()).toEqual([a.id, c.id].sort());
    expect(prompts).toHaveLength(1);
    await expect(m.remove(a.id)).rejects.toThrow('not hidden any more');
  });

  it('forgets the words of a hidden comment after 60 days, but not the decision', async () => {
    const c = say('[spam] One');
    await later();
    await later(61 * DAY);
    expect(m.status().hidden).toEqual([]);
    expect(state(c)).toBe('hidden');
  });
});

describe('when something is in the way', () => {
  it('waits for the end of a usage limit', async () => {
    const c = say('[spam] Buy this');
    fails = new LimitError(now + 5 * 60 * MIN);
    await later();
    expect(m.status().problem).toContain('limit of your AI');
    expect(limitedUntil).toBeGreaterThan(now);
    fails = null;
    await later(60 * MIN);
    expect(prompts).toHaveLength(1);
    await later(5 * 60 * MIN);
    expect(state(c)).toBe('hidden');
    expect(m.status().problem).toBeNull();
  });

  it('begins nothing on a plan that is used up already', async () => {
    say('Hello');
    limitedUntil = now + 3 * 60 * MIN;
    await later();
    expect(prompts).toHaveLength(0);
    expect(m.status().problem).toContain('limit of your AI');
  });

  it('hides later what YouTube did not take, without asking the AI twice', async () => {
    const c = say('[spam] Buy this');
    g.state.quota = true;
    await later();
    expect(state(c)).toBe('due');
    expect(m.status().problem).toContain('allowance');
    g.state.quota = false;
    await later(7 * 60 * MIN);
    expect(state(c)).toBe('hidden');
    expect(prompts).toHaveLength(1);
  });

  it('hides the others when one is gone or refused', async () => {
    const [a, b, c] = [say('[spam] One'), say('[spam] Two'), say('[spam] Three')];
    whileJudging = () => { g.state.comments = g.state.comments.filter((x: any) => x.id !== a.id) as never; g.state.refuse.add(b.id); };
    await later();
    expect([a, b, c].map(state)).toEqual(['removed', 'failed', 'hidden']);
    expect(m.status()).toMatchObject({ problem: null });
  });

  it('stops trying when YouTube refuses everything', async () => {
    for (let i = 0; i < 12; i++) g.state.refuse.add(say(`[spam] ${i}`).id);
    await later();
    expect(m.status().hidden.filter((c) => c.state === 'failed')).toHaveLength(5);
    expect(m.status().problem).toContain('could not be checked');
  });

  it('is content with a channel that has no comments', async () => {
    g.state.commentsOff = true;
    await later();
    expect(m.status()).toMatchObject({ problem: null, checkedAt: now });
  });

  it('says when YouTube needs to be connected again', async () => {
    tokens = { access: 'a', refresh: 'r', expires: 0 };
    g.state.revoked = true;
    await later();
    expect(lost).toBe(1);
  });

  it('reads a flood in portions, the newest first', async () => {
    for (let i = 0; i < 250; i++) say(`Hello ${i}`, { at: now - (250 - i) * MIN });
    await later();
    expect(prompts).toHaveLength(5);
    expect(prompts[0]).toContain('Hello 249');
    await later();
    expect(prompts).toHaveLength(7);
    expect(m.status().read).toBe(250);
  });
});

describe('saving what was read', () => {
  it('keeps all of it or nothing', () => {
    const c = { id: 'a', videoId: 'v', author: 'Ann', text: 'Hi', at: 0, updated: '' };
    expect(() => db.together(() => { db.saveComment(c, null); throw new Error('cut off'); })).toThrow('cut off');
    expect(db.comment('a')).toBeNull();
    db.together(() => db.saveComment(c, null));
    expect(db.comment('a')?.state).toBe('ok');
  });
});

describe('checking the AI', () => {
  const c = (id: string, text: string, author = 'Ann'): Comment => ({ id, text, author, authorId: 'x', videoId: 'v', at: 0, updated: '', parent: null });
  const by = (comment: number, quote: string, kind: 'scam' | 'spam' = 'scam') => ({ comment, quote, kind });
  it('takes only what quotes the comment or the name', () => {
    const list = [c('a', 'Great video'), c('b', '𝗧𝗲𝗹𝗲𝗴𝗿𝗮𝗺 me  at @rich'), c('d', 'Hello', 'Deep Things Official')];
    const found = flagged({ flagged: [by(1, 'send money'), by(2, 'telegram me at'), by(3, 'Official'), by(9, 'Hello'), by(1, ' ')] }, list, 'spam');
    expect([...found.keys()]).toEqual(['b', 'd']);
  });
});
