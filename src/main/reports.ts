import type { NewsKey } from '../shared/news';
import type { Notice, Settings, Video } from '../shared/types';
import { clock, total } from './agents/talk';
import type { Channel } from './chat';
import type { Db } from './db';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
/** Windows can report one waking more than once. */
const SAME_WAKING = 3 * MIN;

export interface ReporterDeps {
  settings: () => Settings;
  /** Somebody is connected. */
  ready: () => boolean;
  /** Sends as soon as it is possible, and tries again when the connection is not there yet. */
  tell: (text: string, picture: string | null) => void;
  /** Sends now, for the moment before the computer sleeps. */
  send: (text: string) => Promise<void>;
  /** Puts it into the conversation, so that Hermes knows what "it" is. */
  remember: (text: string, asks: boolean) => void;
  /** The text of the daily summary. */
  daily: () => string;
  /** The summary that went out last, and the hour that was chosen then. */
  last: { get: () => { hour: number; at: number } | null; set: (v: { hour: number; at: number } | null) => void };
  now?: () => number;
}

/** Which switch a notice belongs to. */
export function newsOf(n: Pick<Notice, 'kind' | 'title' | 'action'>): NewsKey {
  if (n.title === 'Published') return 'tellPosted';
  if (n.kind === 'decision' || n.action?.type === 'review') return 'tellNeedsYou';
  return n.kind === 'info' && /was updated to/.test(n.title) ? 'tellUpdates' : 'tellProblems';
}

/** Writes to the owner without being asked, but only about what they chose. */
export class Reporter {
  /** The computer sleeps only for a short while to look for an answer. That is not news. */
  private nap = false;
  private wokeAt = 0;
  /** Until when the owner knows about a limit, by who takes over. */
  private readonly limits = new Map<string | null, number>();
  private readonly now: () => number;

  constructor(private readonly d: ReporterDeps) { this.now = d.now ?? Date.now; }

  wants(key: NewsKey) { return this.d.ready() && this.d.settings()[key]; }

  say(key: NewsKey, text: string, more: { asks?: boolean; picture?: string | null } = {}) {
    if (!this.wants(key)) return;
    this.d.remember(text, Boolean(more.asks));
    this.d.tell(text, more.picture ?? null);
  }

  /** All channels run into the same limit, and one message about it is enough. */
  limit(until: number, backup: string | null) {
    if (!this.wants('tellLimit') || this.now() < (this.limits.get(backup) ?? 0)) return;
    const end = Math.max(until, this.now() + MIN);
    this.limits.set(backup, end);
    this.say('tellLimit', backup ? `The usage limit is reached until ${clock(end)}. ${backup} takes over.` : `The usage limit is reached. The work goes on ${clock(end)}.`);
  }

  /** The computer sleeps in a moment. Waits until the message is out, but not for long. */
  async sleeping(until: number | null, nap: boolean) {
    this.nap = nap;
    if (nap || !this.wants('tellSleep')) return;
    const text = `The computer goes to sleep now${until ? ` and wakes ${clock(until)}` : ', until you wake it'}. What you write meanwhile is read when it is awake.`;
    let timer: NodeJS.Timeout;
    await Promise.race([this.d.send(text).catch(() => {}), new Promise((r) => { timer = setTimeout(r, 30_000); })]).finally(() => clearTimeout(timer));
  }

  /** The computer is awake, whoever put it to sleep. These messages stay out of the conversation, so a question before them can still be answered with a yes. */
  awake() {
    const { nap } = this;
    this.nap = false;
    if (nap || this.now() - this.wokeAt < SAME_WAKING) { this.wokeAt = this.now(); return; }
    this.wokeAt = this.now();
    if (this.wants('tellWake')) this.d.tell('The computer is awake again.', null);
  }

  /** Hydrogen started together with the computer. */
  turnedOn() {
    this.wokeAt = this.now();
    if (this.wants('tellWake')) this.d.tell('The computer is on, and Hydrogen is running.', null);
  }

  /** Called now and then. Sends the daily summary when its time has come, or later when the computer was asleep. */
  tick() {
    const hour = this.d.settings().tellDaily;
    const last = this.d.last.get();
    if (hour === null || !this.d.ready()) { if (last) this.d.last.set(null); return; }
    const now = this.now();
    // A time that was only just chosen begins with its next hour.
    if (last?.hour !== hour) { this.d.last.set({ hour, at: now }); return; }
    const due = new Date(now);
    due.setHours(hour, 0, 0, 0);
    if (due.getTime() > now) due.setDate(due.getDate() - 1);
    if (last.at >= due.getTime()) return;
    this.d.last.set({ hour, at: now });
    const text = this.d.daily();
    this.d.remember(text, false);
    this.d.tell(text, null);
  }
}

const name = (v: Video) => `"${v.details?.title ?? v.title}"`;
const views = (db: Db, v: Video) => { const m = db.latestMetrics(v.id); return m ? ` (${m.views} views)` : ''; };

/** What happened and what comes next, one part per channel. Written from Hydrogen's own numbers, so it uses no AI. */
export function dailySummary(channels: Channel[], now: number): string {
  // A single video that is done has no news.
  const parts = channels.filter((c) => !c.single || c.engine.status().phase !== 'idle').map((c) => {
    const { db } = c;
    const list = (title: string, videos: Video[], more: (v: Video) => string = () => '') => (videos.length ? `${title}: ${videos.map((v) => name(v) + more(v)).join(', ')}` : '');
    const { text, until } = c.engine.status();
    const waiting = db.videos('awaiting_approval');
    return [
      channels.length > 1 ? c.name : '',
      list('Published since yesterday', db.videos('published').filter((v) => now - (v.publishedAt ?? 0) < DAY), (v) => views(db, v)),
      list('Waits for your yes', waiting),
      list('Goes out next', db.videos('scheduled'), (v) => (v.publishAt ? ` ${clock(v.publishAt)}` : '')),
      waiting.length ? '' : `Now: ${text}${until ? ` ${clock(until)}` : ''}`,
      c.single ? '' : `Last 7 days: ${total(db.days(7))}`,
    ].filter(Boolean).join('\n');
  });
  return `Your daily summary\n\n${parts.join('\n\n') || 'No channel is set up yet.'}`;
}
