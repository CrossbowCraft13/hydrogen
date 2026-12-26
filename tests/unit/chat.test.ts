import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LimitError, SignedOutError } from '../../src/main/agents/errors';
import { TalkSchema, type Said } from '../../src/main/agents/talk';
import { Chat, type Channel } from '../../src/main/chat';
import { Db } from '../../src/main/db';
import { CLAUDE_ROUTE } from '../../src/main/providers/router';
import { DEFAULT_SETTINGS, type Settings, type Video, type VideoStatus } from '../../src/shared/types';

const NOW = new Date(2026, 11, 24, 12, 0).getTime();
const root = mkdtempSync(join(tmpdir(), 'hydrogen-chat-'));

let channels: Channel[];
let sent: { text: string; picture?: string }[];
let prompts: string[];
let replies: (object | Error | ((prompt: string) => object))[];
let history: Said[];
let app: Settings;
let limited: number | null;
let now: number;
let chat: Chat;
let shows: boolean;
/** When the plan refreshes, if Claude Code would say that it is used up. */
let used: number | null;
let resumed: () => void;
/** Keeps a message on its way to the phone. */
let hold: Promise<void> | null;

const video = (title: string, status: VideoStatus, more: Partial<Video> = {}): Video => {
  const dir = join(root, title.replace(/\W+/g, '-'));
  mkdirSync(dir, { recursive: true });
  return {
    id: `id-${title}`, status, format: 'video', title, dir, critique: null, sessionId: null, feedback: null, youtubeId: null, uploadUrl: null, publishAt: null, publishedAt: null, reviewed: [], attempts: 0, error: null, createdAt: NOW, updatedAt: NOW,
    brief: { title, format: 'video', hook: 'A light blinks', premise: `The premise of ${title}`, beats: ['one', 'two'], style: 'dark', targetSeconds: 60, whyItShouldWork: 'curiosity' },
    details: { title, description: `About ${title}`, tags: ['sea'], categoryId: '27', realisticSyntheticContent: false }, ...more,
  };
};
function channel(name: string, single = false): Channel {
  const db = new Db(join(mkdtempSync(join(root, 'db-')), 'h.db'), () => now);
  db.updateSettings({ onboarded: true, about: 'The deep sea' });
  return {
    id: name, name, single, db, ready: true, progress: () => null, kept: () => [],
    engine: {
      status: () => ({ phase: 'waiting', text: 'A video is waiting for your approval', until: null }), nextWork: () => null, pause: vi.fn(), approve: vi.fn(), requestChanges: vi.fn(), discard: vi.fn(), edit: vi.fn(), drop: vi.fn(),
      nudge: vi.fn((t: string, n: number | null) => { db.addNudge(t, n); }), setMode: vi.fn(), refresh: vi.fn(async () => {}), startNext: vi.fn(() => null),
    },
    hermes: {
      writeSoul: () => {},
      ask: async (prompt: string, schema: any) => { prompts.push(prompt); const r = replies.shift() ?? { reply: 'Nothing more.' }; if (r instanceof Error) throw r; return schema.parse(typeof r === 'function' ? r(prompt) : r); },
    },
  };
}
/** Says something and waits for everything that comes back. */
const say = async (text: string) => {
  const before = sent.length;
  const quick = await chat.hear(text);
  if (quick !== null) return quick;
  await vi.waitFor(() => expect(chat.busy).toBe(false));
  return sent.slice(before).at(-1)?.text ?? '';
};
const label = (prompt: string, title: string) => new RegExp(`(V\\d+) \\[video\\] "${title}"`).exec(prompt)![1];

beforeEach(() => {
  now = NOW;
  used = hold = null;
  resumed = vi.fn();
  [sent, prompts, replies, history, limited, shows] = [[], [], [], [], null, true];
  app = { ...DEFAULT_SETTINGS };
  channels = [channel('Midnight Zone')];
  chat = new Chat({
    channels: () => channels, open: () => channels[0].id, history: { get: () => history, set: (h) => { history = h; } }, app: () => ['Hydrogen 1.4.1.'], settings: () => app, setApp: async (p) => { app = { ...app, ...p }; },
    router: { pick: () => (limited ? null : CLAUDE_ROUTE), nextFree: () => limited ?? 0, limited: (_id, until) => { limited = until; }, unwell: () => {}, explain: (_r, e) => e },
    send: async (text, picture) => { sent.push({ text, picture }); await hold; }, typing: () => shows, checkPlan: async () => { limited ??= used; }, resumed, now: () => now,
  });
});

describe('talking with Hermes', () => {
  it('knows what is going on and what was said before', async () => {
    const { db } = channels[0];
    db.saveVideo(video('Glass squid', 'awaiting_approval'));
    db.saveVideo(video('Marble volcano', 'published', { youtubeId: 'abc', publishedAt: NOW - 3 * 86_400_000, critique: { score: 7, strengths: [], improvements: [] } }));
    db.addMetrics('id-Marble volcano', { views: 1234, likes: 50, comments: 6 });
    db.addLesson('Short openings work', 'one video', null);
    db.addNudge('More volcanoes', 10);
    db.addActivity('claude', 'Editing picture and sound');
    chat.news('"Glass squid" is ready.', true);
    replies = [{ reply: 'It is about a squid made of glass.' }, { reply: 'It has 1234 views.' }];
    expect(await say('what is it about?')).toBe('It is about a squid made of glass.');
    for (const fact of ['The premise of Glass squid', '1234 views', 'You rated it 7/10', 'Short openings work', 'More volcanoes', 'Editing picture and sound', 'Hydrogen 1.4.1.', '"Glass squid" is ready.', 'what is it about?']) expect(prompts[0]).toContain(fact);
    await say('and the last one, how did it do?');
    expect(prompts[1]).toContain('You (Thu, Dec 24, 12:00 PM): It is about a squid made of glass.');
  });

  it('looks closer before it answers', async () => {
    channels[0].db.saveVideo(video('Glass squid', 'published', { youtubeId: 'abc', publishedAt: NOW }));
    replies = [(p) => ({ lookUp: [label(p, 'Glass squid'), 'numbers', 'V99'], actions: [{ do: 'pause' }] }), { reply: 'It opens with a blinking light.' }];
    expect(await say('how does the squid video start?')).toBe('It opens with a blinking light.');
    expect(prompts[1]).toContain('Hook: A light blinks');
    expect(prompts[1]).toContain('nothing to look up under "V99"');
    expect(channels[0].engine.refresh).toHaveBeenCalledOnce();
    expect(channels[0].engine.pause).not.toHaveBeenCalled(); // Not while it is still looking.
  });

  it('does what can be taken back at once, and says so itself', async () => {
    const { db, engine } = channels[0];
    db.saveVideo(video('Glass squid', 'awaiting_approval'));
    const n = db.addNudge('More volcanoes', 3);
    replies = [(p) => ({
      reply: 'Good idea, daily suits the channel.', actions: [
        { do: 'set', setting: 'postsPerWeek', value: '7' }, { do: 'set', setting: 'effort', value: 'high' }, { do: 'nudge', text: 'Something funny with crabs', lasts: 'always' }, { do: 'forget_nudge', nudge: 'N1' },
        { do: 'edit', video: label(p, 'Glass squid'), title: 'See-through' }, { do: 'change', video: label(p, 'Glass squid'), text: 'A faster ending' }, { do: 'pause' },
      ],
    })];
    const said = await say('post daily, think harder, something funny with crabs from now on, no volcanoes, call the squid one See-through, make its ending faster and pause');
    expect(said).toMatch(/^Good idea, daily suits the channel\.\n\n/);
    for (const line of ['Posts per week: 7. It was automatic.', 'How long the AI thinks: high.', 'Nudge for every video from now on: Something funny with crabs', 'Nudge removed: More volcanoes', 'New title: "See-through".', 'A faster ending', 'Paused.']) expect(said).toContain(line);
    expect(db.settings().postsPerWeek).toBe(7);
    expect(app.effort).toBe('high');
    expect(db.nudges().map((x) => x.text)).toEqual(['Something funny with crabs']);
    expect(db.nudges()[0].id).not.toBe(n.id);
    expect(engine.edit).toHaveBeenCalledWith('id-Glass squid', { title: 'See-through', description: undefined });
    expect(engine.requestChanges).toHaveBeenCalledWith('id-Glass squid', 'A faster ending');
    expect(engine.pause).toHaveBeenCalledWith(true);
  });

  it('changes what Hermes writes about on its own', async () => {
    replies = [{ actions: [{ do: 'set', setting: 'tellSleep', value: 'off' }, { do: 'set', setting: 'tellDaily', value: '8' }, { do: 'set', setting: 'tellPlanned', value: 'on' }] }, { actions: [{ do: 'set', setting: 'tellDaily', value: 'off' }, { do: 'set', setting: 'tellDaily', value: '25' }] }];
    const said = await say('no sleep messages, but tell me each new idea and send a summary at 8');
    expect(app).toMatchObject({ tellSleep: false, tellDaily: 8, tellPlanned: true });
    for (const line of ['Message "The computer is about to sleep": off. It was on.', 'Daily summary as a message: at 8 AM. It was off.', 'Message "The next video is chosen": on.']) expect(said).toContain(line);
    expect(await say('and no summary after all')).toContain('has to be a full hour');
    expect(app.tellDaily).toBeNull();
    expect(prompts[1]).toContain('tellDaily (Daily summary as a message): at 8 AM.');
  });

  it('never publishes, discards or gives up without a yes', async () => {
    const { db, engine } = channels[0];
    db.saveVideo(video('Glass squid', 'awaiting_approval'));
    db.saveVideo(video('Marble volcano', 'producing'));
    const wish = (p: string) => ({ reply: 'Sure.', actions: [{ do: 'approve', video: label(p, 'Glass squid') }] });
    replies = [wish];
    expect(await say('I like it, put it online')).toBe('Sure.\n\nReply "yes" to publish "Glass squid" on YouTube.');
    expect(engine.approve).not.toHaveBeenCalled();
    expect(await say('Yes!')).toContain('Approved.');
    expect(engine.approve).toHaveBeenCalledOnce();

    // No, silence and a change of subject all leave things as they are.
    replies = [(p) => ({ actions: [{ do: 'discard', video: label(p, 'Glass squid') }, { do: 'drop', video: label(p, 'Marble volcano') }, { do: 'set', setting: 'mode', value: 'auto' }] })];
    const asked = await say('throw it all away and run alone');
    for (const q of ['- discard "Glass squid" for good', '- give up "Marble volcano"', '- let Midnight Zone publish without asking you, starting now with "Glass squid"']) expect(asked).toContain(q);
    expect(await say('no')).toBe('All right, nothing was changed.');
    replies = [wish, { reply: 'Two.' }, { reply: 'Yes to what?' }];
    await say('publish the squid');
    expect(await say('how many videos are there?')).toBe('Two.');
    expect(await say('yes')).toBe('Yes to what?');
    replies = [wish];
    await say('publish the squid');
    now += 2 * 3_600_000;
    await say('yes');
    expect(engine.approve).toHaveBeenCalledOnce();
    for (const f of [engine.discard, engine.drop, engine.setMode]) expect(f).not.toHaveBeenCalled();
  });

  it('understands a yes in other words, but only as an answer to its own question', async () => {
    channels[0].db.saveVideo(video('Glass squid', 'awaiting_approval'));
    replies = [{ reply: 'Hm.', confirmed: true }, (p) => ({ actions: [{ do: 'approve', video: label(p, 'Glass squid') }] }), { reply: 'Great.', confirmed: true }];
    await say('yes, that would be lovely');
    expect(channels[0].engine.approve).not.toHaveBeenCalled();
    await say('publish it');
    expect(await say('yeah go for it, looks great')).toContain('Approved. "Glass squid" goes to YouTube.');
    expect(prompts[2]).toContain('has no answer yet: publish "Glass squid" on YouTube');
    expect(channels[0].engine.approve).toHaveBeenCalledOnce();
  });

  it('refuses what is unclear or not allowed, and does the rest', async () => {
    replies = [{ reply: 'Let me see.', actions: [
      { do: 'approve', video: 'V7' }, { do: 'set', setting: 'provider', value: 'openai' }, { do: 'set', setting: 'constructor', value: 'x' }, { do: 'set', setting: 'onboarded', value: false }, { do: 'set', setting: 'postsPerWeek', value: 900 }, { do: 'nudge' }, { do: 'set', setting: 'format', value: 'short' },
    ] }];
    const said = await say('do odd things');
    expect(said.match(/^Not done: /gm)).toHaveLength(6);
    expect(said).toContain('Posts per week stays as it is, because it has to be a whole number from 1 to 14, or automatic.');
    expect(said).toContain('Format: short. It was automatic.');
    expect(channels[0].db.settings()).toMatchObject({ onboarded: true, postsPerWeek: null, format: 'short' });
  });

  it('needs to know which channel is meant when there are several', async () => {
    channels.push(channel('Tiny Robots'));
    replies = [{ actions: [{ do: 'nudge', text: 'More gears' }, { do: 'nudge', channel: 'C2', text: 'More rust', lasts: '1' }, { do: 'resume' }] }];
    const said = await say('more gears, and rust for the robots, and go on');
    expect(said).toContain('Not done: it was not clear which channel is meant.');
    expect(said).toContain('Tiny Robots: Nudge for the next video: More rust');
    expect(said).toContain('Working again: Midnight Zone, Tiny Robots.');
    expect(channels.map((c) => c.db.nudges().length)).toEqual([0, 1]);
  });

  it('starts the next video, or says why not', async () => {
    replies = [{ actions: [{ do: 'start' }] }, { actions: [{ do: 'start' }] }];
    expect(await say('make another one now')).toBe('The next video is started now.');
    vi.mocked(channels[0].engine.startNext).mockReturnValue('Hydrogen is paused.');
    expect(await say('and another one')).toBe('Not done: Hydrogen is paused.');
  });

  it('sends a picture', async () => {
    const v = video('Glass squid', 'awaiting_approval');
    channels[0].db.saveVideo(v);
    writeFileSync(join(v.dir, 'thumbnail.png'), 'x');
    replies = [(p) => ({ reply: 'Here it is.', actions: [{ do: 'picture', video: label(p, 'Glass squid') }] })];
    await say('show me the thumbnail');
    expect(sent[0]).toEqual({ text: 'Glass squid', picture: join(v.dir, 'thumbnail.png') });
  });
});

describe('when Hermes cannot answer', () => {
  it('says until when, shows the state, and keeps the short commands', async () => {
    replies = [new LimitError(NOW + 3 * 3_600_000)];
    const said = await say('how is it going?');
    expect(said).toContain('Hermes can answer again Thu, Dec 24, 3:00 PM');
    expect(said).toContain('Midnight Zone: A video is waiting for your approval');
    expect(limited).toBe(NOW + 3 * 3_600_000); // The channels know it now too.
    expect(await say('hello?')).toContain('Hermes can answer again');
    expect(prompts).toHaveLength(1); // Nobody was asked at the limit.
    expect(await say('pause')).toBe('Paused.');
    expect(resumed).not.toHaveBeenCalled();
    expect(await say('resume')).toBe('Working again.');
    expect(resumed).toHaveBeenCalledOnce();
    limited = null;
    replies = [new SignedOutError()];
    expect(await say('hello?')).toContain('Claude is signed out');
  });

  it('does not touch a plan that the owner has used up', async () => {
    used = NOW + 3_600_000;
    expect(await say('hello?')).toContain('Hermes can answer again Thu, Dec 24, 1:00 PM');
    expect(prompts).toEqual([]);
  });

  it('answers commands while Hermes thinks, and later messages together', async () => {
    let go = () => {};
    channels[0].hermes.ask = async (prompt: string) => { prompts.push(prompt); if (prompts.length === 1) await new Promise<void>((r) => { go = r; }); return TalkSchema.parse({ reply: `Answer ${prompts.length}` }) as any; };
    await chat.hear('first question');
    expect(chat.busy).toBe(true);
    expect(await chat.hear('status')).toContain('Midnight Zone');
    await chat.hear('second');
    await chat.hear('third');
    go();
    await vi.waitFor(() => expect(sent.map((s) => s.text)).toEqual(['Answer 1', 'Answer 2']));
    expect(prompts[1]).toContain('second\nthird');
  });
});

describe('a plain yes', () => {
  it('approves right after the news, and not later in the conversation', async () => {
    const { db, engine } = channels[0];
    db.saveVideo(video('Glass squid', 'awaiting_approval'));
    chat.news('"Glass squid" is ready.', true);
    replies = [{ reply: 'Shall I make the title shorter?' }, { reply: 'Which one?' }];
    await say('nice');
    expect(await say('ok')).toBe('Which one?');
    expect(engine.approve).not.toHaveBeenCalled();
    chat.news('"Glass squid" is ready.', true);
    expect(await say('ok')).toContain('Approved.');
    expect(engine.approve).toHaveBeenCalledOnce();
  });

  it('counts as soon as the question can be read, even while it is still being sent', async () => {
    const { db, engine } = channels[0];
    db.saveVideo(video('Glass squid', 'awaiting_approval'));
    replies = [(p) => ({ actions: [{ do: 'approve', video: label(p, 'Glass squid') }] })];
    let delivered = () => {};
    hold = new Promise((r) => { delivered = r; });
    await chat.hear('put it out');
    await vi.waitFor(() => expect(sent.at(-1)?.text).toContain('Reply "yes"'));
    expect(chat.busy).toBe(true);
    expect(await chat.hear('yes')).toContain('Approved.');
    expect(engine.approve).toHaveBeenCalledOnce();
    delivered();
    await vi.waitFor(() => expect(chat.busy).toBe(false));
    expect(prompts).toHaveLength(1);
  });

  it('means nothing when news came between the question and the answer', async () => {
    const { db, engine } = channels[0];
    db.saveVideo(video('Glass squid', 'awaiting_approval'));
    db.saveVideo(video('Marble volcano', 'producing'));
    replies = [(p) => ({ actions: [{ do: 'drop', video: label(p, 'Marble volcano') }] }), { reply: 'Do you mean the squid or the volcano?' }];
    await say('stop the volcano one');
    chat.news('"Glass squid" is ready.', true);
    expect(await say('yes')).toBe('Do you mean the squid or the volcano?');
    expect(engine.approve).not.toHaveBeenCalled();
    expect(engine.drop).not.toHaveBeenCalled();
  });
});

describe('a single video', () => {
  beforeEach(() => {
    channels.push(channel('Rocket birthday', true));
    channels[1].db.set('order', { about: 'A birthday video for my sister, who loves space.', use: '', media: [], format: 'video', seconds: null, narration: true, without: [] });
    channels[1].db.saveVideo(video('Rocket birthday', 'awaiting_approval'));
  });

  it('is told apart from a channel, which goes on being the one that is meant', async () => {
    replies = [{ reply: 'Sure.', actions: [{ do: 'nudge', text: 'More jellyfish' }, { do: 'start' }] }];
    expect(await say('more jellyfish please, and start')).toContain('More jellyfish');
    expect(prompts[0]).toContain('# Single video C2: "Rocket birthday"');
    expect(prompts[0]).toContain('A birthday video for my sister');
    expect(prompts[0]).toContain('who runs the channel for them');
    expect(channels[0].engine.nudge).toHaveBeenCalledOnce();
    expect(channels[0].engine.startNext).toHaveBeenCalledOnce();
  });

  it('can be changed and accepted, but not published, steered or thrown away', async () => {
    const { engine } = channels[1];
    replies = [
      (p) => ({ actions: [{ do: 'change', video: label(p, 'Rocket birthday'), text: 'A longer ending' }] }),
      (p) => ({ actions: [{ do: 'discard', video: label(p, 'Rocket birthday') }, { do: 'nudge', channel: 'C2', text: 'More planets' }, { do: 'pause', channel: 'C2' }] }),
      (p) => ({ actions: [{ do: 'approve', video: label(p, 'Rocket birthday') }] }),
    ];
    await say('make the ending longer');
    expect(engine.requestChanges).toHaveBeenCalledWith('id-Rocket birthday', 'A longer ending');
    const answer = await say('throw it away, more planets, and pause it');
    expect(answer).toContain('can only be deleted in Hydrogen\'s window');
    expect(answer).toContain('That only works for a channel.');
    expect(engine.discard).not.toHaveBeenCalled();
    expect(engine.nudge).not.toHaveBeenCalled();
    expect(engine.pause).toHaveBeenCalledWith(true);
    expect(channels[0].engine.pause).not.toHaveBeenCalled();
    expect(await say('I like it')).toContain('"Rocket birthday" is ready to download in Hydrogen.');
    expect(engine.approve).toHaveBeenCalledOnce();
  });

  it('answers the exact words too', async () => {
    const { engine } = channels[1];
    expect(await say('discard')).toContain('can only be deleted in Hydrogen\'s window');
    expect(await say('approve')).toContain('ready to download');
    expect(engine.discard).not.toHaveBeenCalled();
    expect(engine.approve).toHaveBeenCalledOnce();
  });

  it('can still be changed once the owner has it, and is enough to talk about without a channel', async () => {
    channels.shift();
    channels[0].db.saveVideo(video('Rocket birthday', 'finished'));
    replies = [(p) => ({ actions: [{ do: 'change', video: label(p, 'Rocket birthday'), text: 'Softer music' }] })];
    await say('softer music');
    expect(channels[0].engine.requestChanges).toHaveBeenCalledWith('id-Rocket birthday', 'Softer music');
    expect(prompts[0]).toContain('looks after the videos they ordered');
    expect(prompts[0]).not.toContain('memory tool');
  });
});

it('knows which channels the videos should feel like', async () => {
  channels[0].db.addReference({ id: 'UCtiny', title: 'Tiny Worlds', avatar: '' });
  await say('which channels do you follow?');
  expect(prompts[0]).toContain('- Tiny Worlds: not looked at yet');
});
