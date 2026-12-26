import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { EngineStatus, Kept, Settings, Video, VideoProgress } from '../shared/types';
import { DownError, KeyError, LimitError, SignedOutError } from './agents/errors';
import type { Hermes } from './agents/hermes';
import { orderSoul, soul } from './agents/prompts';
import { clock, closeUp, plainValue, TALK_SETTINGS, TalkSchema, talkPrompt, type Deed, type Labels, type Said, type Talk } from './agents/talk';
import type { Db } from './db';
import type { Engine } from './engine';
import { parseCommand } from './messenger';
import type { Router } from './providers/router';

/** A channel that can be talked about. */
export interface Channel {
  id: string; name: string; db: Db;
  /** One video that belongs to no channel. It follows its own order and is downloaded, not published. */
  single?: boolean;
  engine: Pick<Engine, 'status' | 'nextWork' | 'pause' | 'approve' | 'requestChanges' | 'discard' | 'edit' | 'drop' | 'nudge' | 'setMode' | 'refresh' | 'startNext'>;
  hermes: Pick<Hermes, 'ask' | 'writeSoul'>;
  /** Its Hermes is set up. */
  ready: boolean;
  progress: () => VideoProgress | null;
  kept: () => Kept[];
}

export interface ChatDeps {
  /** Every channel that has finished its setup. */
  channels: () => Channel[];
  /** The channel that is open in the window. */
  open: () => string;
  router: Pick<Router, 'pick' | 'limited' | 'unwell' | 'nextFree' | 'explain'>;
  history: { get: () => Said[]; set: (h: Said[]) => void };
  /** What is worth knowing about the app and the computer, one fact per line. */
  app: () => string[];
  settings: () => Settings;
  /** Changes a setting of the app itself. */
  setApp: (patch: Partial<Settings>) => Promise<void>;
  send: (text: string, picture?: string) => Promise<void>;
  /** Asks how full the owner's plan is, so that a chat never goes beyond it. */
  checkPlan: () => Promise<unknown>;
  /** Work was allowed again, so a limit may be looked at anew. */
  resumed: () => void;
  /** Shows that an answer is being written. False where the service cannot show it. */
  typing: () => boolean;
  now?: () => number;
}

/** Something to be done. `ask` is set when it cannot be taken back, and then it waits for the owner's yes. */
interface Step { ask: string | null; run: () => string | Promise<string> }

const MIN = 60_000;
const KEEP = 24;
/** A question from Hydrogen that is older than this is not answered by a yes any more. */
const OPEN = 60 * MIN;
const YES = /^(?:yes|yep|yeah|yes please|sure|ok|okay|do it|go ahead|confirm|confirmed)[.!]*$/i;
const NO = /^(?:no|nope|no thanks|cancel|stop|don'?t|never ?mind)[.!]*$/i;
const KEEPS_SINGLE = 'A single video can only be deleted in Hydrogen\'s window. You can still say what should change.';
const taken = (title: string) => `Good. "${title}" is ready to download in Hydrogen.`;
const upper = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
/** A chat is not the place for a long text, and the services cut long messages into pieces. */
const LONGEST = 3500;

/**
 * The conversation with the owner on their phone. Exact commands are carried out at once and without any AI.
 * Everything else goes to Hermes, which answers and names what should be done. Only this class does it, from a fixed list,
 * and what cannot be taken back waits for a yes. What was done is written by Hydrogen, not by Hermes, so it is always true.
 */
export class Chat {
  private queue: string[] = [];
  private thinking = false;
  /** An answer is being thought about. Once it is on its way, the owner may already be replying to it. */
  private composing = false;
  private open: { steps: Step[]; at: number } | null = null;
  private readonly now: () => number;

  constructor(private readonly d: ChatDeps) { this.now = d.now ?? Date.now; }

  /** Hermes is working on an answer. */
  get busy() { return this.thinking; }

  private remember(who: Said['who'], text: string, asks = false) {
    this.d.history.set([...this.d.history.get(), { who, text: text.slice(0, 1500), at: this.now(), ...(asks ? { asks } : {}) }].slice(-KEEP));
  }

  /** News that Hydrogen sent on its own, so that "what is it about?" makes sense afterwards. */
  news(text: string, asks: boolean) {
    // With two questions in the air, a plain yes could mean either. Then it means neither, and Hermes finds out.
    const clash = this.open !== null;
    this.open = null;
    this.remember('hydrogen', text, asks && !clash);
  }

  forget() { this.open = null; this.queue = []; this.d.history.set([]); }

  /** A message from the owner. Returns the answer when it is there at once. Otherwise Hermes answers later. */
  async hear(text: string): Promise<string | null> {
    if (!text) return null;
    const quick = await this.quick(text);
    if (quick !== null) {
      this.remember('owner', text);
      this.remember('hydrogen', quick);
      return quick;
    }
    this.queue.push(text);
    void this.converse();
    return null;
  }

  // Exact words

  private async quick(text: string): Promise<string | null> {
    const open = this.open && this.now() - this.open.at < OPEN ? this.open : null;
    const free = !this.composing && !this.queue.length;
    if (open && free && (YES.test(text) || NO.test(text))) {
      this.open = null;
      if (NO.test(text)) return 'All right, nothing was changed.';
      const { done, failed } = await this.carryOut(open.steps);
      return [...done, ...failed].join('\n');
    }
    // A plain yes only approves a video when that was the last thing Hydrogen asked.
    const c = parseCommand(text, free && Boolean(this.d.history.get().at(-1)?.asks));
    if (!c) return null;
    const channels = this.d.channels();
    const waiting = channels.flatMap((s) => s.db.videos('awaiting_approval').map((v) => ({ s, v })));
    if (c.type === 'help') return `Write to me as you would to a person. Ask what is going on, or say what should change.\n\nThese words always work, even when Hermes cannot answer:\nstatus\npause or resume\n${waiting.length ? 'approve\nchange: what should be different\ndiscard\nWhen several videos wait, add their number, such as "approve 2".' : ''}`.trim();
    if (c.type === 'status') return this.status();
    if (c.type === 'pause' || c.type === 'resume') { this.pause(channels, c.type === 'pause'); return c.type === 'pause' ? 'Paused.' : 'Working again.'; }
    if (!('n' in c)) return null;
    if (!waiting.length) return 'No video is waiting for you.';
    if (waiting.length > 1 && c.n === null) return `Several videos wait. Add the number, such as "${c.type} 1":\n${waiting.map((w, i) => `${i + 1}. ${w.v.title}`).join('\n')}`;
    const w = waiting[(c.n ?? 1) - 1];
    if (!w) return 'There is no video with that number.';
    if (c.type === 'change') { w.s.engine.requestChanges(w.v.id, c.text); return `Claude makes that change to "${w.v.title}".`; }
    if (w.s.single && c.type === 'discard') return KEEPS_SINGLE;
    if (c.type === 'approve') { w.s.engine.approve(w.v.id); return w.s.single ? taken(w.v.title) : `Approved. "${w.v.title}" goes to YouTube.`; }
    w.s.engine.discard(w.v.id);
    return `Discarded "${w.v.title}".`;
  }

  private pause(channels: Channel[], stop: boolean) {
    for (const c of channels) c.engine.pause(stop);
    if (!stop) this.d.resumed();
  }

  private status(): string {
    return this.d.channels().map((s) => {
      const e: EngineStatus = s.engine.status();
      const p = ['planning', 'producing', 'describing', 'publishing', 'learning'].includes(e.phase) ? s.progress() : null;
      return `${s.name}: ${e.text}${e.until ? ` (${clock(e.until)})` : ''}${p ? `. ${s.single ? 'A' : `${p.title}, a`}bout ${p.percent}%` : ''}`;
    }).join('\n') || 'No channel is set up yet.';
  }

  // Conversation

  /** Answers one message after the other. What arrives meanwhile is answered together. */
  private async converse() {
    if (this.thinking) return;
    this.thinking = true;
    let shows = this.d.typing();
    // Where nobody can see that an answer is coming, a word says so.
    const wait = shows ? null : setTimeout(() => { void this.d.send('One moment.').catch(() => {}); }, 6000);
    const typing = setInterval(() => { shows = shows && this.d.typing(); }, 4500);
    try {
      while (this.queue.length) {
        this.composing = true;
        const text = this.queue.splice(0).join('\n');
        const before = this.d.history.get();
        this.remember('owner', text);
        const { answer, by } = await this.answer(text, before).then((a) => ({ answer: a, by: 'hermes' as const }), (e) => ({ answer: this.excuse(e as Error), by: 'hydrogen' as const }));
        this.composing = false;
        if (!answer) continue;
        this.remember(by, answer);
        if (wait) clearTimeout(wait);
        await this.d.send(answer.slice(0, LONGEST)).catch(() => {});
      }
    } finally {
      if (wait) clearTimeout(wait);
      clearInterval(typing);
      this.thinking = false;
    }
  }

  /** Why Hermes cannot answer, with what still works. */
  private excuse(e: Error): string {
    const why = e instanceof LimitError ? `Hermes can answer again ${clock(Math.max(e.until, this.now() + MIN))}, when the limit of your AI ends.`
      : e instanceof SignedOutError ? 'Hermes cannot answer because Claude is signed out. Sign in again in Hydrogen\'s window.'
        : e instanceof KeyError ? `Hermes cannot answer because ${e.provider} needs a new key. Paste it in Hydrogen's settings.`
          : `Hermes could not answer: ${e.message.slice(0, 200)}`;
    return `${why}\n\n${this.status()}\n\n"status", "pause" and "resume" still work.`;
  }

  private async answer(text: string, history: Said[]): Promise<string> {
    const channels = this.d.channels();
    // The memory of a channel is worth more here than that of a single video.
    const able = channels.filter((c) => c.ready).sort((a, b) => Number(Boolean(a.single)) - Number(Boolean(b.single)));
    const me = able.find((c) => c.id === this.d.open() && !c.single) ?? able[0];
    if (!me) throw new Error('it is not set up yet.');
    const open = this.open && this.now() - this.open.at < OPEN ? this.open : null;
    this.open = null; // A question that is not answered now is withdrawn.
    const found: string[] = [];
    let labels: Labels;
    let r: Talk;
    for (let round = 0; ; round++) {
      const t = talkPrompt({
        text, history, app: this.d.app(), settings: this.d.settings(), found, me: channels.indexOf(me), now: this.now(), open: open?.steps.map((s) => s.ask!) ?? [],
        subjects: channels.map((c) => ({ name: c.name, single: c.single, db: c.db, status: c.engine.status(), next: c.engine.nextWork(), progress: c.progress(), kept: c.kept() })),
      });
      labels = t.labels;
      r = await this.ask(me, t.prompt);
      if (!r.lookUp.length || round >= 2) break;
      found.push(...await this.lookUp(r.lookUp, labels, channels));
    }
    const steps: Step[] = [];
    const failed: string[] = [];
    for (const a of r.actions) try { steps.push(this.step(a, labels, channels)); } catch (e) { failed.push(`Not done: ${(e as Error).message}`); }
    const now = [...(r.confirmed && open ? open.steps : []), ...steps.filter((s) => !s.ask)];
    const later = steps.filter((s) => s.ask);
    const result = await this.carryOut(now);
    if (later.length) this.open = { steps: later, at: this.now() };
    const asked = later.length === 1 ? `Reply "yes" to ${later[0].ask}.` : later.length ? `Reply "yes" to do all of this:\n${later.map((s) => `- ${s.ask}`).join('\n')}` : '';
    const reply = r.reply.trim();
    return [reply, [...result.done, ...result.failed, ...failed].join('\n'), asked].filter(Boolean).join('\n\n') || 'I have nothing to add to that.';
  }

  /** Hermes with the memory of one channel, through whoever answers for it right now. */
  private async ask(c: Channel, prompt: string): Promise<Talk> {
    if (this.d.router.pick('hermes')?.id === 'claude') await this.d.checkPlan();
    const via = this.d.router.pick('hermes');
    if (!via) throw new LimitError(this.d.router.nextFree('hermes'));
    c.hermes.writeSoul(c.single ? orderSoul(c.db.settings()) : soul(c.db.settings(), c.name));
    // A chat should not take minutes, so without a wish of the owner Hermes thinks briefly.
    try { return await c.hermes.ask(prompt, TalkSchema, { via: { ...via, effort: via.effort === 'auto' ? 'low' : via.effort }, timeoutMs: 5 * MIN }); } catch (e) {
      const why = this.d.router.explain(via, e as Error);
      // The channels should not run into the same limit.
      if (why instanceof LimitError) this.d.router.limited(why.route ?? via.id, Math.max(this.now() + MIN, why.until));
      if (why instanceof DownError) this.d.router.unwell(why);
      // Somebody else may be able to answer.
      if ((why instanceof LimitError || why instanceof DownError) && this.d.router.pick('hermes')) return this.ask(c, prompt);
      throw why;
    }
  }

  private async lookUp(wanted: string[], labels: Labels, channels: Channel[]): Promise<string[]> {
    const out: string[] = [];
    for (const w of new Set(wanted.map((x) => x.trim()))) {
      if (w.toLowerCase() === 'numbers') {
        const results = await Promise.allSettled(channels.map((c) => c.engine.refresh()));
        out.push(results.every((r) => r.status === 'fulfilled') ? 'The numbers above are fresh from YouTube. YouTube itself is up to two days behind with some of them.' : 'YouTube gave no fresh numbers just now. The ones above are the last known.');
        continue;
      }
      const at = labels.videos.get(w.toUpperCase());
      const v = at && channels[at.channel].db.video(at.id);
      out.push(v ? closeUp(w.toUpperCase(), v, channels[at.channel].db) : `There is nothing to look up under "${w.slice(0, 40)}".`);
    }
    return out;
  }

  // Actions

  private async carryOut(steps: Step[]) {
    const done: string[] = [];
    const failed: string[] = [];
    for (const s of steps) try { done.push(await s.run()); } catch (e) { failed.push(`Not done: ${(e as Error).message}`); }
    return { done, failed };
  }

  /** Checks one wish of Hermes and turns it into something that can be done. Anything unclear is refused, not guessed. */
  private step(a: Deed, labels: Labels, channels: Channel[]): Step {
    const many = channels.length > 1;
    const where = (c: Channel) => (many ? `${c.name}: ` : '');
    const now = (run: Step['run']): Step => ({ ask: null, run });
    const subject = (): Channel => {
      const n = /^C(\d+)$/i.exec(a.channel?.trim() ?? '');
      const real = channels.filter((c) => !c.single);
      const c = n ? channels[Number(n[1]) - 1] : real.length === 1 ? real[0] : null;
      if (!c) throw new Error('it was not clear which channel is meant.');
      return c;
    };
    const channel = (): Channel => {
      const c = subject();
      if (c.single) throw new Error(`"${c.name}" is a single video. That only works for a channel.`);
      return c;
    };
    const video = (...status: Video['status'][]): { c: Channel; v: Video } => {
      const at = labels.videos.get(a.video?.trim().toUpperCase() ?? '');
      const c = at && channels[at.channel];
      const v = c?.db.video(at!.id);
      if (!c || !v) throw new Error('it was not clear which video is meant.');
      if (status.length && !status.includes(v.status)) throw new Error(status[0] === 'awaiting_approval' ? `"${v.title}" is not waiting for you.` : `"${v.title}" is not in the making any more.`);
      return { c, v };
    };
    const text = (what: string) => { const t = a.text?.trim() ?? ''; if (t.length < 3) throw new Error(`${what} was missing.`); return t; };

    switch (a.do) {
      case 'pause': case 'resume': {
        const stop = a.do === 'pause';
        const which = a.channel ? [subject()] : channels;
        return now(() => { this.pause(which, stop); return `${stop ? 'Paused' : 'Working again'}${many ? `: ${which.map((c) => c.name).join(', ')}` : ''}.`; });
      }
      case 'start': {
        const c = channel();
        return now(() => { const why = c.engine.startNext(); if (why) throw new Error(`${where(c)}${why}`); return `${where(c)}The next video is started now.`; });
      }
      case 'approve': { const { c, v } = video('awaiting_approval'); if (c.single) return now(() => { c.engine.approve(v.id); return taken(v.title); }); return { ask: `publish "${v.title}" on YouTube`, run: () => { const title = c.db.video(v.id)?.title ?? v.title; c.engine.approve(v.id); return `Approved. "${title}" goes to YouTube.`; } }; }
      case 'discard': { const { c, v } = video('awaiting_approval', 'finished'); if (c.single) throw new Error('a single video can only be deleted in Hydrogen\'s window.'); return { ask: `discard "${v.title}" for good`, run: () => { c.engine.discard(v.id); return `Discarded "${v.title}".`; } }; }
      case 'drop': { const { c, v } = video('planned', 'producing', 'describing', 'publishing'); if (c.single) throw new Error('a single video can only be deleted in Hydrogen\'s window.'); return { ask: `give up "${v.title}"`, run: () => { c.engine.drop(v.id); return `Gave up "${v.title}".`; } }; }
      case 'change': { const { c, v } = video('awaiting_approval', 'finished'); const t = text('What should be different'); return now(() => { c.engine.requestChanges(v.id, t); return `Sent back to Claude: "${v.title}". ${t}`; }); }
      case 'edit': {
        const { c, v } = video('awaiting_approval', 'finished');
        const [title, description] = [a.title?.trim() || undefined, a.text?.trim() || undefined];
        if (!title && !description) throw new Error('the new title or description was missing.');
        return now(() => { c.engine.edit(v.id, { title, description }); return [title && `New title: "${title}".`, description && `New description: ${description}`].filter(Boolean).join('\n'); });
      }
      case 'nudge': {
        const c = channel();
        const t = text('The idea');
        const n = a.lasts === 'always' ? null : Number(a.lasts ?? 3);
        return now(() => { c.engine.nudge(t, n); return `${where(c)}Nudge for ${n === null ? 'every video from now on' : n === 1 ? 'the next video' : `the next ${n} videos`}: ${t}`; });
      }
      case 'forget_nudge': {
        const at = labels.nudges.get(a.nudge?.trim().toUpperCase() ?? '');
        const c = at && channels[at.channel];
        const n = c?.db.nudges().find((x) => x.id === at!.id);
        if (!c || !n) throw new Error('it was not clear which nudge is meant.');
        return now(() => { c.db.removeNudge(n.id); return `${where(c)}Nudge removed: ${n.text}`; });
      }
      case 'look': {
        const c = channel();
        const t = text('The new look').slice(0, 1500);
        return now(() => { const old = c.db.get<string>('look'); c.db.set('look', t); return `${where(c)}New look for every video: ${t}${old ? `\nIt was: ${old}` : ''}`; });
      }
      case 'picture': {
        const { v } = video();
        const file = ['thumbnail.png', 'sheet.jpg'].map((f) => join(v.dir, f)).find((f) => existsSync(f));
        if (!file) throw new Error(`there is no picture of "${v.title}" yet.`);
        return now(async () => { await this.d.send(v.title, file); return `The picture of "${v.title}" is above.`; });
      }
      case 'set': return this.setting(a, channel);
    }
  }

  private setting(a: Deed, channel: () => Channel): Step {
    const key = a.setting?.trim() as keyof Settings;
    const s = Object.hasOwn(TALK_SETTINGS, key ?? '') ? TALK_SETTINGS[key]! : null;
    if (!s) throw new Error('that can only be changed in Hydrogen\'s window.');
    let value: unknown;
    try { value = s.read(a.value); } catch (e) { throw new Error(`${s.name} stays as it is, because ${(e as Error).message}.`); }
    const patch = { [key]: value } as Partial<Settings>;
    if (s.app) return { ask: null, run: async () => { const was = this.d.settings()[key]; await this.d.setApp(patch); const show = s.show ?? plainValue; return `${s.name}: ${show(value)}. It was ${show(was)}.`; } };
    const c = channel();
    const where = this.d.channels().length > 1 ? `${c.name}: ` : '';
    if (key === 'mode') {
      const waiting = c.db.videos('awaiting_approval');
      if (value === 'manual') return { ask: null, run: () => { c.engine.setMode('manual'); return `${where}From now on every video waits for your yes.`; } };
      return {
        ask: `let ${c.name} publish without asking you${waiting.length ? `, starting now with ${waiting.map((v) => `"${v.title}"`).join(' and ')}` : ''}`,
        run: () => { c.engine.setMode('auto'); return `${where}Videos are published without waiting for you.`; },
      };
    }
    return { ask: null, run: () => { const was = c.db.settings()[key]; c.db.updateSettings(patch); return `${where}${upper(s.name)}: ${plainValue(value)}${/[.!?]$/.test(plainValue(value)) ? '' : '.'}${was === '' ? '' : ` It was ${plainValue(was)}.`}`; } };
  }
}
