import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import type { z } from 'zod';
import type { NewsKey } from '../shared/news';
import { NUDGE_LENGTHS, type Brief, type Details, type EngineStatus, type Metrics, type Mode, type Nudge, type Order, type Point, type Reference, type Settings, type Strategy, type Video } from '../shared/types';
import type { Claude } from './agents/claude';
import { aboutAi, BackError, DownError, KeyError, LimitError, SignedOutError } from './agents/errors';
import { frameFacts, measureFacts, numberFacts, proven, type Fact } from './agents/evidence';
import type { Hermes } from './agents/hermes';
import * as P from './agents/prompts';
import { clock, numbers } from './agents/talk';
import type { Db } from './db';
import { offers, type KeptLibrary } from './keep';
import { Maker, measuresOf, type Studio } from './maker';
import type { Route, Router } from './providers/router';
import { withCredits } from './studio/footage';
import { contactSheet, tile } from './studio/media';
import { channelIn, ReconnectError, YouTubeError, type TrendItem, type YouTube } from './youtube';

export interface EngineDeps {
  db: Db;
  hermes: Pick<Hermes, 'ask' | 'writeSoul'>;
  claude: Pick<Claude, 'produce' | 'look'>;
  router: Pick<Router, 'pick' | 'limited' | 'limitedUntil' | 'unwell' | 'nextFree' | 'explain'>;
  /** Asks how full the owner's Claude plan is, and tells the router when it is used up. `fresh` does not accept an answer from a moment ago. */
  checkPlan?: (fresh: boolean) => Promise<unknown>;
  kept: Pick<KeptLibrary, 'list' | 'give' | 'take' | 'used'>;
  /** How many specialists may work on a video at the same time. */
  team: (via: Route) => number;
  /** How many scenes this computer can render at the same time. */
  renders: number;
  cores: number;
  gear?: string;
  /** The computer is short of memory. */
  tight?: () => boolean;
  youtube: Pick<YouTube, 'upload' | 'setThumbnail' | 'videoState' | 'videoMetrics' | 'channelDays' | 'retention' | 'comments' | 'niche' | 'study' | 'feel'>;
  studio: () => Promise<Studio>;
  /** Set when this engine makes one single video instead of running a channel. It never uploads anything. `media` is the folder with the owner's files. */
  single?: { order: () => Order; media: string };
  /** Why work cannot start yet, or null when everything is connected. */
  blocked: () => string | null;
  channelName: () => string;
  videosDir: string;
  kit: string;
  region: string;
  changed: () => void;
  signedOut: () => void;
  keyRefused: (provider: string) => void;
  youtubeLost: () => void;
  /** Something the owner may want to read on their phone. */
  tell?: (key: NewsKey, text: string) => void;
  /** A usage limit is reached until then. `backup` goes on meanwhile. Without one the work stops. */
  limited?: (until: number, backup: string | null) => void;
  now?: () => number;
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** When results are studied, in hours after publishing. YouTube's own numbers lag by about two days. */
const CHECKPOINTS = [48, 168, 672];
/** As often as Hermes may post, when every video waits for the first results of the one before. */
const MOST_PER_WEEK = Math.floor(7 * 24 / CHECKPOINTS[0]);
const DEFAULT_STRATEGY: Pick<Strategy, 'postsPerWeek' | 'bestHour'> = { postsPerWeek: 3, bestHour: 17 };

export class Engine {
  private busy = false;
  private again = false;
  private abort: AbortController | null = null;
  private current: EngineStatus = { phase: 'idle', text: '', until: null };
  private readonly now: () => number;
  private readonly maker: Maker;

  constructor(private readonly d: EngineDeps) {
    this.now = d.now ?? Date.now;
    this.maker = new Maker({
      db: d.db, claude: d.claude, router: d.router, studio: d.studio, team: d.team, renders: d.renders, cores: d.cores, gear: d.gear, tight: d.tight, changed: d.changed,
      ask: (prompt, schema) => this.ask(prompt, schema), frames: (v) => this.frames(v), say: (t) => this.set('producing', t),
      background: (v) => ({ ...this.remarks(), references: this.referencesOf(v), look: d.db.get<string>('look'), kept: d.kept.list().filter((k) => v.kept?.includes(k.id)) }),
    });
  }

  status(): EngineStatus { return this.current; }

  private set(phase: EngineStatus['phase'], text: string, until: number | null = null) {
    this.current = { phase, text, until };
    this.d.changed();
  }

  /** When there is something to do again without anyone's help, or null. The computer may sleep until then. */
  nextWork(): number | null {
    const { db } = this.d;
    const s = db.settings();
    if (!s.onboarded || s.paused) return null;
    const times = db.videos('scheduled').flatMap((v) => (v.publishAt ? [v.publishAt + 5 * MIN] : []));
    if (this.current.phase === 'waiting' && this.current.until) return this.current.until;
    for (const v of db.videos('published')) for (const c of CHECKPOINTS) if (!v.reviewed.includes(c) && v.publishedAt) times.push(v.publishedAt + c * HOUR);
    const later = times.filter((t) => t > this.now());
    return later.length ? Math.min(...later) : null;
  }

  /** Hermes, through whoever answers for it right now. */
  private async ask<T>(prompt: string, schema: z.ZodType<T>): Promise<T> {
    const via = this.d.router.pick('hermes');
    if (!via) throw new LimitError(this.d.router.nextFree('hermes'));
    try { return await this.d.hermes.ask(prompt, schema, { signal: this.abort?.signal, via }); } catch (e) { throw this.abort?.signal.aborted ? e : this.d.router.explain(via, e as Error); }
  }

  /** Works until there is nothing left to do right now. Calls while it is busy are remembered. */
  async kick(): Promise<void> {
    if (this.busy) { this.again = true; return; }
    this.busy = true;
    try {
      do { this.again = false; while (await this.step()) { /* Keep going. */ } } while (this.again);
    } finally { this.busy = false; }
  }

  /** Stops the current work. It continues from where it was on the next kick. */
  stop() { this.abort?.abort(); }

  /** A backup makes the video right now. */
  get away() { return this.maker.away; }

  /** Takes the work back from a backup as soon as the Claude plan has room again, also in the middle of a long step. */
  async backToClaude(): Promise<void> {
    const free = () => this.away && this.d.router.pick('claude')?.id === 'claude';
    if (!free()) return;
    await this.d.checkPlan?.(true); // One limit has ended, but another one may still be reached.
    if (free()) this.maker.comeBack();
  }

  /** Once nothing runs any more. */
  async settled(): Promise<void> { while (this.busy) await new Promise((r) => setTimeout(r, 50)); }

  // Owner actions

  setMode(mode: Mode) {
    this.d.db.updateSettings({ mode });
    if (mode === 'auto') for (const v of this.d.db.videos('awaiting_approval')) this.move(v, 'publishing');
    void this.kick();
  }

  pause(paused: boolean) {
    this.d.db.updateSettings({ paused });
    if (paused) this.stop(); else { this.d.db.set('waitUntil', 0); this.d.db.set('failures', 0); }
    void this.kick();
    this.d.changed();
  }

  /** Something that was in the way is fixed, such as a sign-in. */
  wake() { this.d.db.set('waitUntil', 0); void this.kick(); }

  /** For a single video this means that the owner has it. It can still be changed afterwards. */
  approve(id: string, edits?: Pick<Details, 'title' | 'description'>) {
    const v = this.waiting(id);
    if (this.d.single) { this.move(v, 'finished'); void this.kick(); return; }
    if (edits && v.details) { v.details = { ...v.details, title: edits.title.trim() || v.details.title, description: edits.description }; v.title = v.details.title; }
    this.d.db.set('approvals', (this.d.db.get<number>('approvals') ?? 0) + 1);
    this.move(v, 'publishing');
    void this.kick();
  }

  requestChanges(id: string, feedback: string) {
    const v = this.waiting(id);
    if (!feedback.trim()) throw new Error('Say what should change.');
    v.feedback = feedback.trim();
    v.uploadUrl = null;
    v.attempts = 0;
    // Only the change is made. The revision and the inspection are over.
    v.making = { ...(v.making ?? { pieces: [], inspection: null }), step: 'assemble', begun: false };
    this.d.db.set('approvals', 0);
    this.move(v, 'producing');
    void this.kick();
  }

  /** Another try at a single video that was given up on. */
  retry(id: string) {
    const v = this.d.db.video(id);
    if (v?.status !== 'failed') throw new Error('This video is not waiting for another try.');
    v.attempts = 0;
    v.error = null;
    // Pieces that nobody managed to make are handed out again from the plan.
    if (v.making?.step === 'scenes') v.making = { step: 'plan', pieces: [], inspection: null };
    this.d.db.updateSettings({ paused: false });
    this.d.db.set('failures', 0);
    this.d.db.set('waitUntil', 0);
    this.move(v, existsSync(join(v.dir, 'hydrogen_kit.py')) ? 'producing' : 'planned');
    void this.kick();
  }

  discard(id: string) {
    const v = this.waiting(id);
    this.move(v, 'discarded');
    this.tidy(v);
    void this.kick();
  }

  /** A new title or description for a video that waits. It goes on waiting. */
  edit(id: string, edits: Partial<Pick<Details, 'title' | 'description'>>) {
    const v = this.waiting(id);
    if (!v.details) throw new Error('This video has no title yet.');
    v.details = { ...v.details, title: edits.title?.trim() || v.details.title, description: edits.description?.trim() || v.details.description };
    v.title = v.details.title;
    this.d.db.saveVideo(v);
    this.d.changed();
  }

  /** Gives up the video in the making, so that Hermes plans another one. Its idea is not used again. */
  drop(id: string) {
    const v = this.d.db.video(id);
    if (!v || !['planned', 'producing', 'describing', 'publishing'].includes(v.status) || v.youtubeId) throw new Error('This video is not in the making any more.');
    this.d.db.set('dropped', id);
    // Whoever works on it stops first, and could still save it until then. The next step puts it away.
    this.stop();
    void this.kick();
  }

  nudge(text: string, videos: number | null) {
    const t = text.trim().slice(0, 600);
    if (t.length < 3) throw new Error('Write a few words about your idea.');
    if (this.d.db.nudges().length >= 8) throw new Error('Eight nudges are active already. Remove one first.');
    if (!NUDGE_LENGTHS.includes(videos)) throw new Error('Choose how long it lasts.');
    this.d.db.addNudge(t, videos);
    this.d.changed();
  }

  /**
   * Starts the next video without waiting for the results of the last one, once. A usage limit, a pause and a video that is
   * not out yet still come first. Returns why it cannot start now, or null.
   */
  startNext(): string | null {
    const { db, router } = this.d;
    const s = db.settings();
    if (!s.onboarded) return 'Setup is not finished yet.';
    if (s.paused) return 'Hydrogen is paused.';
    const blocked = this.d.blocked();
    if (blocked) return `${blocked}.`;
    const v = db.videos('planned', 'producing', 'describing', 'publishing', 'awaiting_approval', 'scheduled')[0];
    if (v) return `"${v.title}" ${v.status === 'awaiting_approval' ? 'is waiting for your approval' : v.status === 'scheduled' ? 'is ready and goes out first' : 'is being made already'}.`;
    if ((db.get<number>('waitUntil') ?? 0) > this.now()) return `${(db.get<string>('waitWhy') ?? 'Hydrogen is waiting').split('. ')[0]}.`;
    if (!router.pick('claude') || !router.pick('hermes')) return 'The usage limit of your AI is reached.';
    db.set('startNext', this.newest()?.id ?? null);
    void this.kick();
    return null;
  }

  private waiting(id: string): Video {
    const v = this.d.db.video(id);
    if (v?.status !== 'awaiting_approval' && v?.status !== 'finished') throw new Error('This video is not waiting for approval any more.');
    return v;
  }

  // The loop

  private async step(): Promise<boolean> {
    const { db } = this.d;
    this.putAway();
    const s = db.settings();
    if (!s.onboarded) { this.set('setup', 'Finish setup to begin'); return false; }
    if (s.paused) { this.set('paused', 'Paused'); return false; }
    const wait = db.get<number>('waitUntil') ?? 0;
    const resting = wait > this.now();
    const rest = () => { this.set('waiting', db.get<string>('waitWhy') ?? 'Waiting', wait); return false; };
    const blocked = this.d.blocked();
    if (resting && (blocked || !db.get('waitForAi'))) return rest();
    if (blocked) { this.set('waiting', blocked); return false; }

    this.abort = new AbortController();
    let active: Video | null = null;
    try {
      if (!this.d.single && await this.settle()) return true;
      if (resting) { // A usage limit stops the AIs, but a finished video still goes out.
        active = db.videos('publishing')[0] ?? null;
        if (!active) return rest();
        await this.advance(active);
        return true;
      }
      if (!this.d.single) {
        if (await this.critique()) return true;
        await this.sync();
        if (await this.review()) return true;
      }

      active = db.videos('planned', 'producing', 'describing', 'publishing')[0] ?? null;
      if (active) { if (active.status !== 'publishing') await this.ready(); await this.advance(active); db.set('failures', 0); return true; }

      if (this.d.single) return await this.orderStep(this.d.single.order());
      if (await this.getFeel()) return true;
      if (db.videos('awaiting_approval').length) { this.set('waiting', 'A video is waiting for your approval'); return false; }
      const next = db.videos('scheduled')[0];
      if (next) { this.set('idle', 'The next video is ready and goes out', next.publishAt); return false; }
      const results = this.resultsAt(s);
      if (results) { this.set('idle', 'Hermes is waiting for the first results. The next video starts', results); return false; }
      await this.plan();
      return true;
    } catch (e) {
      return await this.recover(e as Error, active);
    } finally { this.abort = null; }
  }

  /** Discards the video that the owner gave up on while it was being made. */
  private putAway() {
    const id = this.d.db.get<string>('dropped');
    if (!id) return;
    this.d.db.set('dropped', null);
    const v = this.d.db.video(id);
    // The upload may have been faster.
    if (!v || v.youtubeId || !['planned', 'producing', 'describing', 'awaiting_approval', 'publishing'].includes(v.status)) return;
    this.move(v, 'discarded');
    this.tidy(v);
    this.d.db.addActivity('hydrogen', `Gave up "${v.title}" because you asked for it`, v.id);
  }

  /** The video that went out last. */
  private newest(): Video | null { return this.d.db.videos('published').reduce<Video | null>((a, v) => (a && (a.publishedAt ?? 0) > (v.publishedAt ?? 0) ? a : v), null); }

  /**
   * When the last video has its first results, while that is still ahead. The next one is planned after Hermes has learned from
   * them. Only an owner who chose to post more often than that, such as daily, gets the next video without the wait.
   */
  private resultsAt(s: Settings): number | null {
    if ((s.postsPerWeek ?? 0) > MOST_PER_WEEK) return null;
    const last = this.newest();
    if (!last?.publishedAt || last.id === this.d.db.get('startNext')) return null;
    const at = last.publishedAt + CHECKPOINTS[0] * HOUR;
    return at > this.now() ? at : null;
  }

  /** Before anything that needs an AI. Without this, work would begin on a plan that is used up, by the owner's other work for example. */
  private async ready() {
    const { router } = this.d;
    if (router.pick('claude')?.id === 'claude' || router.pick('hermes')?.id === 'claude') await this.d.checkPlan?.(false);
    for (const who of ['claude', 'hermes'] as const) if (!router.pick(who)) throw new LimitError(router.nextFree(who));
  }

  private async recover(e: Error, active: Video | null): Promise<boolean> {
    const { db } = this.d;
    if (this.abort?.signal.aborted) return false;
    const wait = (ms: number, why: string, forAi = false) => { db.set('waitUntil', this.now() + ms); db.set('waitWhy', why); db.set('waitForAi', forAi); this.set('waiting', why, this.now() + ms); return false; };
    if (e instanceof BackError) { db.addActivity('hydrogen', 'Your Claude plan has room again, so Claude takes over from the backup', active?.id ?? null); return true; }
    if (e instanceof LimitError || e instanceof SignedOutError || e instanceof KeyError || e instanceof DownError) {
      const { router } = this.d;
      // Without a route nobody was asked, because everyone is at a limit that the router knows already.
      const id = e.route ?? (e instanceof LimitError ? null : 'claude');
      if (e instanceof LimitError && id) {
        router.limited(id, Math.max(this.now() + MIN, e.until));
        // The words of an error do not always say when the limit ends.
        if (id === 'claude') await this.d.checkPlan?.(true);
        if (this.abort?.signal.aborted) return false;
      }
      if (e instanceof SignedOutError) { this.d.signedOut(); router.limited('claude', this.now() + 10 * MIN, 'access'); }
      if (e instanceof KeyError) { this.d.keyRefused(e.route); router.limited(e.route, this.now() + DAY, 'access'); }
      if (e instanceof DownError) { router.unwell(e); db.addActivity('hydrogen', e.message, active?.id ?? null); }
      const [maker, chief] = [router.pick('claude'), router.pick('hermes')];
      if (maker && chief) { // The backup, or the first choice again.
        if (id) db.addActivity('hydrogen', maker.id === id ? `Another model of ${maker.name} takes over` : `${maker.name} takes over`, active?.id ?? null);
        if (id && e instanceof LimitError) this.d.limited?.(router.limitedUntil(id) ?? e.until, maker.name);
        return true;
      }
      const until = Math.max(maker ? 0 : router.nextFree('claude'), chief ? 0 : router.nextFree('hermes'));
      if (e instanceof LimitError) this.d.limited?.(until, null);
      return wait(Math.max(MIN, until - this.now()), e instanceof SignedOutError ? 'Claude needs you to sign in again' : e instanceof KeyError ? `${e.provider} needs a new key` : e instanceof DownError ? `${e.provider} is not answering. Trying again` : router.limitedUntil('claude') ? 'Claude\'s usage limit is reached. Work continues' : 'The limit of your AI is reached. Work continues', e instanceof LimitError || e instanceof DownError);
    }
    if (e instanceof ReconnectError) { this.d.youtubeLost(); return wait(MIN, 'YouTube needs to be connected again'); }
    if (e instanceof YouTubeError && e.temporary) return wait(/upload|quota/i.test(e.reason) ? 6 * HOUR : 15 * MIN, 'YouTube is not accepting requests right now. Trying again');

    const fresh = active && db.video(active.id);
    const failures = (db.get<number>('failures') ?? 0) + 1;
    db.set('failures', failures);
    db.addActivity('hydrogen', `Problem: ${e.message}`, fresh?.id ?? null);
    if (fresh) {
      fresh.attempts++;
      fresh.error = e.message;
      if (fresh.attempts >= 3) {
        this.move(fresh, 'failed');
        if (this.d.single) db.addNotice('action', 'Your video could not be made', `"${fresh.title}" failed three times. The last problem was: ${e.message}`);
        else db.addNotice('info', 'A video was given up on', `"${fresh.title}" failed three times, so Hermes moves on to the next idea. The last problem was: ${e.message}`);
      } else db.saveVideo(fresh);
    }
    if (failures >= 6) {
      db.updateSettings({ paused: true });
      db.addNotice('action', 'Hydrogen stopped to avoid wasting your Claude usage', `Six steps in a row failed. The last problem was: ${e.message}`, { type: 'resume', label: 'Try again' });
      this.set('paused', 'Stopped after repeated problems');
      return false;
    }
    return wait(2 ** failures * MIN, 'Something went wrong. Trying again');
  }

  private move(v: Video, status: Video['status']) { v.status = status; this.d.db.saveVideo(v); this.d.changed(); }

  private withMetrics(videos: Video[]): (Video & { metrics: Metrics | null })[] { return videos.map((v) => ({ ...v, metrics: this.d.db.latestMetrics(v.id) })); }

  private soul(s: Settings) { this.d.hermes.writeSoul(P.soul(s, this.d.channelName())); }

  // Planning

  /** Real footage can be downloaded here. */
  private async films() { return Boolean((await this.d.studio()).ytdlp); }

  private async plan() {
    const { db } = this.d;
    await this.ready();
    const s = db.settings();
    this.set('planning', 'Hermes is choosing the next video');
    this.soul(s);
    const made = db.videos('published', 'scheduled', 'awaiting_approval', 'discarded', 'failed');
    const trends = await this.trends(s);
    const rejected: string[] = [];
    const references = db.references().filter((r) => r.feel);
    for (let i = 0; i < 3; i++) {
      const nudges = await this.studied(db.nudges());
      const brief: Brief = await this.ask(P.planPrompt({
        settings: s, strategy: db.strategy(), lessons: db.lessons(), trends, now: this.now(), rejected, nudges, references, footage: s.footage && await this.films(), look: db.get<string>('look'), kept: this.d.kept.list(),
        videos: this.withMetrics(db.videos('published', 'scheduled')),
      }), P.BriefSchema);
      if (s.format === 'video' || s.format === 'short') brief.format = s.format;
      brief.targetSeconds = P.targetSeconds(brief, s);
      const twin = P.tooClose(brief, made);
      if (twin) { rejected.push(`"${brief.title}" repeats "${twin.details?.title ?? twin.title}"`); continue; }
      const { id } = this.begin(brief, { references: references.map((r) => r.id) });
      db.set('startNext', null);
      db.useNudges(nudges.map((n) => n.id), id);
      db.addActivity('hermes', `Planned "${brief.title}"${nudges.length ? ', following your nudge' : ''}`, id);
      this.d.tell?.('tellPlanned', `The next video is "${brief.title}". ${brief.premise}`);
      return;
    }
    throw new Error('Hermes kept repeating earlier videos.');
  }

  private begin(brief: Brief, more: Pick<Video, 'order' | 'references'>): Video {
    const id = randomUUID();
    const v: Video = {
      id, status: 'planned', format: brief.format, title: brief.title, brief, details: null, critique: null, dir: join(this.d.videosDir, id),
      sessionId: null, feedback: null, youtubeId: null, uploadUrl: null, publishAt: null, publishedAt: null, reviewed: [], attempts: 0, error: null,
      createdAt: this.now(), updatedAt: this.now(), making: { step: 'plan', pieces: [], inspection: null }, ...more,
    };
    this.d.db.saveVideo(v);
    return v;
  }

  /** A single video is planned once. After that there is only the owner's word to wait for. */
  private async orderStep(order: Order): Promise<boolean> {
    const { db } = this.d;
    const v = db.videos()[0];
    if (v) { this.set(v.status === 'awaiting_approval' ? 'waiting' : 'idle', v.status === 'failed' ? 'This video did not work out' : v.status === 'finished' ? 'Your video is done' : 'Your video is ready'); return false; }
    await this.ready();
    this.set('planning', 'Hermes is planning your video');
    const s = db.settings();
    this.d.hermes.writeSoul(P.orderSoul(s));
    const brief: Brief = await this.ask(P.orderPrompt(order, s, !order.without.includes('ytdlp') && await this.films()), P.BriefSchema);
    brief.format = order.format;
    brief.targetSeconds = P.orderSeconds(order, brief);
    db.addActivity('hermes', `Planned "${brief.title}"`, this.begin(brief, { order }).id);
    return true;
  }

  /** Looks at the channels that nudges name, once each, so Hermes knows what "like that one" means. */
  private async studied(nudges: Nudge[]): Promise<Nudge[]> {
    const { db } = this.d;
    for (const n of nudges) {
      const who = n.reference === undefined ? channelIn(n.text) : null;
      const via = who ? this.d.router.pick('claude', 'look') : null;
      if (!who || !via?.sees) continue;
      this.set('planning', `Looking at ${who}`);
      try {
        const c = await this.d.youtube.study(who);
        if (!c) { db.describeNudge(n.id, ''); db.addActivity('hydrogen', `${who} was not found on YouTube, so Hermes only has your words`); continue; }
        const looks = await this.describePictures(c.pictures, n.id, P.STUDY, via);
        db.describeNudge(n.id, `${looks} Usual length: ${c.seconds} seconds. Its newest titles: ${c.titles.map((t) => `"${t}"`).join(', ')}`);
        db.addActivity('claude', `Looked at how ${who} makes its videos`);
      } catch (e) {
        if (this.abort?.signal.aborted || e instanceof ReconnectError) throw e;
        const why = this.d.router.explain(via, e as Error);
        if (aboutAi(why)) throw why;
        db.addActivity('hydrogen', `${who} could not be looked at: ${(e as Error).message}`);
      }
    }
    this.set('planning', 'Hermes is choosing the next video');
    return db.nudges();
  }

  /** Has Claude describe pictures from another channel, side by side on one sheet. The pictures are deleted. */
  private async describePictures(pictures: string[], name: string, question: string, via: Route): Promise<string> {
    const sheet = join(this.d.videosDir, `study-${name}.jpg`);
    try {
      const { media } = await this.d.studio();
      mkdirSync(this.d.videosDir, { recursive: true });
      await tile(media, pictures, sheet);
      return (await this.d.claude.look(sheet, question, via, this.abort?.signal)).slice(0, 2500);
    } finally {
      rmSync(dirname(pictures[0]), { recursive: true, force: true });
      rmSync(sheet, { force: true });
    }
  }

  /** The channels whose feel a video was planned with. One that was added later waits for the next video. */
  private referencesOf(v: Video): Reference[] { return this.d.db.references().filter((r) => r.feel && v.references?.includes(r.id)); }

  /** One that was read without pictures is looked at again once an AI that can see is at work. */
  private toLookAt(via: Route | null): Reference | undefined {
    return this.d.db.references().find((x) => (!x.feel || (!x.feel.looks && via?.sees)) && (!x.problem || this.now() - x.problem.at > 6 * HOUR));
  }

  /** Looks at one channel that the owner wants this one to feel like. False when there is none left to look at. */
  private async getFeel(): Promise<boolean> {
    const { db, router } = this.d;
    if (!this.toLookAt(router.pick('claude', 'look'))) return false;
    await this.ready();
    const via = router.pick('claude', 'look')!;
    const r = this.toLookAt(via);
    if (!r) return false;
    this.set('learning', `Getting a feel for ${r.title}`);
    try {
      const c = await this.d.youtube.feel(r.id);
      if (!c) throw new Error('It has no public videos.');
      const see = via.sees && c.pictures.length > 0;
      if (via.sees && !see) throw new Error('Its pictures could not be loaded.');
      if (!see && c.pictures[0]) rmSync(dirname(c.pictures[0]), { recursive: true, force: true });
      const looks = see ? await this.describePictures(c.pictures, r.id, P.feelQuestion(c.inside), via) : '';
      db.updateReference(r.id, { feel: { looks, length: c.length, titles: c.titles }, problem: undefined });
      db.addActivity('claude', `Got a feel for ${r.title}`);
    } catch (e) {
      if (this.abort?.signal.aborted || e instanceof ReconnectError) throw e;
      const why = router.explain(via, e as Error);
      if (aboutAi(why)) throw why;
      db.updateReference(r.id, { problem: { at: this.now(), text: (e as Error).message } });
      db.addActivity('hydrogen', `${r.title} could not be looked at: ${(e as Error).message}`);
    }
    this.d.changed();
    return true;
  }

  private async trends(s: Settings): Promise<TrendItem[]> {
    const { db } = this.d;
    const saved = db.get<{ at: number; items: TrendItem[] }>('trends');
    if (saved && this.now() - saved.at < DAY) return saved.items;
    const query = (db.get<string[]>('keywords') ?? []).slice(0, 2).join('|') || s.about.split(/\s+/).slice(0, 6).join(' ');
    // Useful, not essential: plan without it when YouTube says no.
    const items = await this.d.youtube.niche(query, this.d.region).catch((e) => { if (e instanceof ReconnectError) throw e; return []; });
    db.set('trends', { at: this.now(), items });
    return items;
  }

  // One video, stage by stage. Every stage is saved, so a restart picks up here.

  private async advance(v: Video) {
    switch (v.status) {
      case 'planned':
        mkdirSync(v.dir, { recursive: true });
        if (this.d.single && existsSync(this.d.single.media)) renameSync(this.d.single.media, join(v.dir, 'media'));
        copyFileSync(this.d.kit, join(v.dir, 'hydrogen_kit.py'));
        v.kept = this.d.kept.give(v.dir).map((k) => k.id);
        return this.move(v, 'producing');
      case 'producing': return this.produce(v);
      case 'describing': return this.describe(v);
      case 'publishing': return this.publish(v);
    }
  }

  private async produce(v: Video) {
    // The tools and the helpers belong together. After an update, a video that was begun before gets the new ones.
    copyFileSync(this.d.kit, join(v.dir, 'hydrogen_kit.py'));
    await this.maker.make(v, this.abort!.signal);
    v.feedback = null;
    v.error = null;
    this.d.db.addActivity('claude', 'Finished the video', v.id);
    this.move(v, 'describing');
  }

  /** What Hermes told Claude about the last videos, newest first. Ratings with YouTube's numbers in them count more, so they come first. */
  private remarks(): { well: Point[]; badly: Point[] } {
    const rated = this.d.db.videos('published').filter((v) => v.critique).slice(-4).reverse().sort((a, b) => Number(b.critique!.basis === 'results') - Number(a.critique!.basis === 'results'));
    const list = (pick: 'strengths' | 'improvements', n: number) => rated.flatMap((v) => v.critique![pick]).map((p): Point => (typeof p === 'string' ? { text: p, proof: '' } : p)).slice(0, n);
    return { well: list('strengths', 6), badly: list('improvements', 10) };
  }

  private async describe(v: Video) {
    const { db } = this.d;
    const s = db.settings();
    this.set('describing', 'Hermes is writing the title and description');
    const frames = await this.frames(v);
    const notesFile = join(v.dir, 'notes.md');
    const notes = existsSync(notesFile) ? readFileSync(notesFile, 'utf8').slice(0, 4000) : '';
    v.details = await this.ask(P.detailsPrompt(v, db.lessons(), s, notes, frames || 'Nobody could look at it. Go by the notes, and only name what they say.', this.referencesOf(v)), P.DetailsSchema);
    v.details.description = withCredits(v.details.description, v.dir, s.footageCredit);
    v.title = v.details.title;
    db.addActivity('hermes', `Titled it "${v.title}"`, v.id);
    if (this.d.single) {
      this.move(v, 'awaiting_approval');
      db.addNotice('action', 'Your video is ready', `"${v.title}" is finished. Watch it, download it, or say what should change.`, { type: 'review', label: 'Watch', videoId: v.id });
      return;
    }
    // The mode is read again: the owner may have switched while this was running.
    if (db.settings().mode === 'auto') return this.move(v, 'publishing');
    this.move(v, 'awaiting_approval');
    db.addNotice('action', 'A video is ready for you', `"${v.title}" is finished. Watch it and approve it to publish.`, { type: 'review', label: 'Review', videoId: v.id });
  }

  /**
   * What the finished video looks like, in words. Hermes cannot be given pictures from a program,
   * so a separate Claude that had no part in the work describes the frames, and Hermes judges.
   * Empty when the AI at work cannot see.
   */
  private async frames(v: Video): Promise<string> {
    const { media } = await this.d.studio();
    const out = join(v.dir, 'sheet.jpg');
    const file = join(v.dir, 'final.mp4');
    const words = join(v.dir, 'frames.md');
    if (existsSync(words) && statSync(words).mtimeMs >= statSync(file).mtimeMs) return readFileSync(words, 'utf8');
    await contactSheet(media, file, out, measuresOf(v.dir)?.seconds ?? v.brief.targetSeconds);
    const via = this.d.router.pick('claude', 'look');
    if (!via) throw new LimitError(this.d.router.nextFree('claude'));
    if (!via.sees) return '';
    let text: string;
    try { text = (await this.d.claude.look(out, P.LOOK, via, this.abort?.signal)).slice(0, 8000); } catch (e) { throw this.abort?.signal.aborted ? e : this.d.router.explain(via, e as Error); }
    writeFileSync(words, text);
    return text;
  }

  /** The next free posting time, or null for right away. */
  nextSlot(): number | null {
    const { db } = this.d;
    const s = db.settings();
    const plan = db.strategy() ?? DEFAULT_STRATEGY;
    const perWeek = s.postsPerWeek ?? Math.min(MOST_PER_WEEK, plan.postsPerWeek);
    const times = db.videos('published', 'scheduled').map((v) => v.publishAt ?? v.publishedAt ?? 0).sort((a, b) => a - b);
    if (!times.length) return null;
    const last = times[times.length - 1];
    const gap = (7 * DAY) / perWeek;
    let at = last + gap;
    if (perWeek <= 7) { // At most once a day: keep to the hour that works best.
      // A week after the matching post keeps the weekly count exact, however the days fall.
      const match = times.at(-perWeek);
      if (times.length >= perWeek && match) at = Math.max(match + 7 * DAY, last + gap * 0.6);
      const near = (days: number) => { const d = new Date(at); d.setDate(d.getDate() + days); d.setHours(plan.bestHour, 0, 0, 0); return d.getTime(); };
      at = [near(-1), near(0), near(1)].filter((t) => t > last + 12 * HOUR).sort((a, b) => Math.abs(a - at) - Math.abs(b - at))[0];
    }
    return at > this.now() + 15 * MIN ? at : null;
  }

  private async publish(v: Video) {
    const { db, youtube } = this.d;
    const s = db.settings();
    this.set('publishing', 'Uploading to YouTube');
    if (!v.youtubeId) {
      if (!v.uploadUrl) { v.publishAt = this.nextSlot(); db.saveVideo(v); }
      try {
        v.youtubeId = await youtube.upload({
          file: join(v.dir, 'final.mp4'), details: { ...v.details!, description: withCredits(v.details!.description, v.dir, s.footageCredit) }, madeForKids: s.madeForKids, language: s.language, publishAt: v.publishAt, uploadUrl: v.uploadUrl, signal: this.abort!.signal,
          onUploadUrl: (u) => { v.uploadUrl = u; db.saveVideo(v); },
          onProgress: (f) => this.set('publishing', `Uploading to YouTube, ${Math.round(f * 100)}%`),
        });
      } catch (e) {
        if (e instanceof YouTubeError && e.reason === 'expired') { v.uploadUrl = null; db.saveVideo(v); }
        throw e;
      }
      db.saveVideo(v); // Before anything else can fail, so this file is never uploaded again.
    }
    const thumb = join(v.dir, 'thumbnail.png');
    if (existsSync(thumb)) {
      await youtube.setThumbnail(v.youtubeId, thumb).catch((e) => {
        if (e instanceof ReconnectError) throw e;
        db.addActivity('hydrogen', `The thumbnail was not accepted: ${(e as Error).message}`, v.id);
        if (!db.get('thumbnailNotice')) {
          db.set('thumbnailNotice', true);
          db.addNotice('action', 'YouTube refused the custom thumbnail', 'Channels need a verified phone number for custom thumbnails. It takes a minute, once.', { type: 'open-url', label: 'Verify', url: 'https://www.youtube.com/verify' });
        }
      });
    }
    v.attempts = 0;
    v.error = null;
    if (v.publishAt && v.publishAt > this.now()) {
      this.move(v, 'scheduled');
      db.addActivity('hydrogen', `Uploaded "${v.title}". YouTube publishes it on time, even if this computer is off`, v.id);
      this.d.tell?.('tellUploaded', `Uploaded "${v.title}". It goes public ${clock(v.publishAt)}.`);
    } else this.published(v, this.now());
  }

  private published(v: Video, at: number) {
    v.publishedAt = at;
    this.move(v, 'published');
    this.d.db.addActivity('hydrogen', `Published "${v.title}"`, v.id);
    this.d.db.addNotice('info', 'Published', v.title, { type: 'open-url', label: 'Watch', url: `https://youtu.be/${v.youtubeId}` });
    this.suggestAuto();
  }

  private async settle(): Promise<boolean> {
    let moved = false;
    for (const v of this.d.db.videos('scheduled')) {
      if (!v.publishAt || v.publishAt > this.now()) continue;
      const state = await this.d.youtube.videoState(v.youtubeId!);
      if (state && !state.failure && state.privacy !== 'public') { // YouTube can take a few minutes. After an hour the owner has changed something.
        if (this.now() - v.publishAt < HOUR) continue;
      }
      if (!state || state.failure) {
        v.error = state?.failure ?? 'deleted';
        this.move(v, 'failed');
        this.d.db.addNotice('info', state ? 'YouTube did not accept a video' : 'A video was removed', state ? `"${v.title}" was refused: ${state.failure}.` : `"${v.title}" is no longer on YouTube.`);
      } else this.published(v, v.publishAt);
      moved = true;
    }
    return moved;
  }

  // Learning

  /** One look back per video, after it is out. Claude sees it with the next brief, so the two never argue. */
  private async critique(): Promise<boolean> {
    const { db } = this.d;
    const v = db.videos('published').find((x) => !x.critique && (db.get<number>(`critique:${x.id}`) ?? 0) < 2 && existsSync(join(x.dir, 'final.mp4')));
    if (!v) return false;
    await this.ready();
    this.set('learning', 'Hermes is rating the video');
    try {
      const facts = [...frameFacts(await this.frames(v)), ...measureFacts(measuresOf(v.dir))];
      const offered = offers(v.dir);
      const look = db.get<string>('look');
      const references = this.referencesOf(v);
      if (!facts.length) { db.set(`critique:${v.id}`, 2); this.tidy(v); return true; }
      const r = await this.ask(P.ratePrompt(v, facts, offered, look, references), P.RatingSchema);
      this.rate(v, r, facts, 'frames');
      // The owner's nudge or chosen channels can change the look later. A single video that turned out differently cannot.
      if (r.look && (!look || db.nudges().length || references.length)) { db.set('look', r.look.slice(0, 1500)); db.addActivity('hermes', look ? 'Changed the channel\'s look' : 'Wrote down the channel\'s look', v.id); }
      const names = new Set(offered.map((o) => o.name));
      const kept = this.d.kept.take(v.dir, r.keep.filter((n) => names.has(n)), v.id);
      if (kept.length) db.addActivity('hermes', `Keeps for later videos: ${kept.map((k) => k.name).join(', ')}`, v.id);
    } catch (e) {
      if (!this.abort?.signal.aborted && !aboutAi(e)) db.set(`critique:${v.id}`, (db.get<number>(`critique:${v.id}`) ?? 0) + 1);
      throw e;
    }
    this.d.kept.used(v.dir);
    this.tidy(v);
    return true;
  }

  /** Saves a rating, without anything that Hermes could not back up. */
  private rate(v: Video, r: { score: number; didWell: { text: string; proof: string[] }[]; didNotDoWell: { text: string; proof: string[] }[] }, facts: Fact[], basis: 'frames' | 'results') {
    const { db } = this.d;
    const [strengths, improvements] = [proven(r.didWell, facts), proven(r.didNotDoWell, facts)];
    if (basis === 'results' && !strengths.length && !improvements.length) return;
    v.critique = { score: Math.round(r.score), strengths, improvements, basis };
    db.saveVideo(v);
    db.addActivity('hermes', `Rated the video ${v.critique.score}/10. ${improvements[0]?.text ?? strengths[0]?.text ?? ''}`.trim(), v.id);
  }

  private async sync(force = false) {
    const { db, youtube } = this.d;
    if (!force && this.now() - (db.get<number>('syncedAt') ?? 0) < 3 * HOUR) return;
    const live = db.videos('published').filter((v) => v.youtubeId).slice(-200);
    const since = Math.min(this.now() - 90 * DAY, ...live.map((v) => v.publishedAt ?? this.now())) - DAY;
    const metrics = await youtube.videoMetrics(live.map((v) => v.youtubeId!), since);
    for (const v of live) { const m = metrics.get(v.youtubeId!); if (m) db.addMetrics(v.id, m); }
    db.saveDays(await youtube.channelDays(90));
    db.set('syncedAt', this.now());
    this.d.changed();
  }

  /** Refreshes the numbers on the dashboard now. */
  async refresh() { if (!this.d.single && !this.d.blocked()) await this.sync(true); }

  private async review(): Promise<boolean> {
    const { db, youtube } = this.d;
    const due = db.videos('published').flatMap((v) => {
      const age = (this.now() - (v.publishedAt ?? this.now())) / HOUR;
      const passed = CHECKPOINTS.filter((c) => age >= c && !v.reviewed.includes(c));
      return passed.length ? [{ v, passed, hours: Math.round(age) }] : [];
    }).slice(0, 5);
    if (!due.length) return false;
    await this.ready();
    this.set('learning', 'Hermes is studying the results');
    await this.sync(true);
    const s = db.settings();
    this.soul(s);
    const detail: P.ReviewInput['due'] = [];
    for (const { v, hours } of due) {
      const [retention, comments] = await Promise.all([youtube.retention(v.youtubeId!, v.publishedAt! - DAY), youtube.comments(v.youtubeId!)]);
      const h = db.metricsHistory(v.id);
      const every = Math.max(1, Math.ceil(h.length / 12));
      const growth = h.filter((_, i) => i % every === 0 || i === h.length - 1).map((m) => `${Math.round((m.at - v.publishedAt!) / HOUR)}h:${m.data.views}`).join(' ');
      detail.push({ video: v, hours, facts: numberFacts(db.latestMetrics(v.id), this.usual(v), retention).map((f) => ({ ...f, label: `V${detail.length + 1}${f.label}` })), comments, growth });
    }
    const before = db.strategy();
    const r = await this.ask(P.reviewPrompt({
      settings: s, strategy: before, lessons: db.lessons(), days: db.days(28), now: this.now(), due: detail, videos: this.withMetrics(db.videos('published')),
    }), P.ReviewSchema);
    db.retireLessons(r.retireLessonIds);
    for (const l of r.lessons) { db.addLesson(l.text, l.evidence, due[0].v.id); db.addActivity('hermes', `Learned: ${l.text}`, due[0].v.id); }
    db.set('strategy', { ...r.strategy, postsPerWeek: Math.min(MOST_PER_WEEK, r.strategy.postsPerWeek) });
    if (r.tellTheOwner) db.addNotice('decision', r.tellTheOwner.title, r.tellTheOwner.body);
    for (const x of r.ratings) { const d = detail[x.video - 1]; if (d) this.rate(d.video, x, d.facts, 'results'); }
    for (const { v, passed } of due) { v.reviewed.push(...passed); db.saveVideo(v); }
    this.d.tell?.('tellResults', [...due.map(({ v }) => `"${v.title}": ${numbers(db.latestMetrics(v.id))}.`), ...r.lessons.slice(0, 3).map((l) => `Learned: ${l.text}`)].join('\n'));
    this.d.changed();
    return true;
  }

  /** The channel's middle video of the same kind, to compare with. */
  private usual(v: Video): Partial<Metrics> {
    const others = this.withMetrics(this.d.db.videos('published')).filter((x) => x.id !== v.id && x.format === v.format && x.metrics).map((x) => x.metrics!);
    if (others.length < 3) return {};
    const middle = (k: keyof Metrics) => { const n = others.flatMap((m) => (m[k] === undefined ? [] : [m[k]!])).sort((a, b) => a - b); return n.length ? n[Math.floor(n.length / 2)] : undefined; };
    return { views: middle('views'), averageViewPercentage: middle('averageViewPercentage'), clickRate: middle('clickRate') };
  }

  /** Manual is the recommended start. Once Hermes has data and the owner keeps approving, automatic makes sense. */
  private suggestAuto() {
    const { db } = this.d;
    const s = db.settings();
    if (s.mode !== 'manual' || s.autoSuggested || (db.get<number>('approvals') ?? 0) < 5 || db.lessons().length < 3) return;
    db.updateSettings({ autoSuggested: true });
    db.addNotice('decision', 'Hermes is ready to run on its own', 'You approved the last five videos without changes, and there is enough data to learn from. In automatic mode, videos are published without waiting for you. You can switch back at any time.', { type: 'set-mode', label: 'Switch to automatic', mode: 'auto' });
  }

  /** Clips and frames take many gigabytes. Keep the result and the scripts. */
  private tidy(v: Video) {
    if (!v.dir.startsWith(this.d.videosDir) || !existsSync(v.dir)) return;
    const keep = new Set(['final.mp4', 'thumbnail.png', 'sheet.jpg', 'frames.md', 'notes.md', 'measures.json']);
    const walk = (dir: string, top: boolean) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) { walk(p, false); if (!readdirSync(p).length) rmSync(p, { recursive: true }); } else if (!(top && keep.has(e.name)) && extname(e.name) !== '.py') rmSync(p, { force: true });
      }
    };
    try { walk(v.dir, true); } catch { /* A file is still open. It is only disk space. */ }
  }
}
