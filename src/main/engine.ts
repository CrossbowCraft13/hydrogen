import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import type { Brief, Details, EngineStatus, Metrics, Mode, Settings, Strategy, Video } from '../shared/types';
import type { Claude, CraftServer } from './agents/claude';
import { LimitError, SignedOutError } from './agents/errors';
import type { Hermes } from './agents/hermes';
import * as P from './agents/prompts';
import type { Db } from './db';
import { checkVideo, contactSheet, type MediaTools } from './studio/media';
import { ReconnectError, YouTubeError, type TrendItem, type YouTube } from './youtube';

export interface Studio { blender: string | null; filmcraft: string | null; media: MediaTools; encoders: string[]; gpu: boolean; craft: (dir: string) => CraftServer[] }

export interface EngineDeps {
  db: Db;
  hermes: Pick<Hermes, 'ask' | 'writeSoul'>;
  claude: Pick<Claude, 'produce' | 'look'>;
  youtube: Pick<YouTube, 'upload' | 'setThumbnail' | 'videoState' | 'videoMetrics' | 'channelDays' | 'retention' | 'comments' | 'niche'>;
  studio: () => Promise<Studio>;
  /** Why work cannot start yet, or null when everything is connected. */
  blocked: () => string | null;
  channelName: () => string;
  videosDir: string;
  kit: string;
  region: string;
  changed: () => void;
  signedOut: () => void;
  youtubeLost: () => void;
  now?: () => number;
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** When results are studied, in hours after publishing. YouTube's own numbers lag by about two days. */
const CHECKPOINTS = [48, 168, 672];
const DEFAULT_STRATEGY: Pick<Strategy, 'postsPerWeek' | 'bestHour'> = { postsPerWeek: 3, bestHour: 17 };

export class Engine {
  private busy = false;
  private again = false;
  private abort: AbortController | null = null;
  private current: EngineStatus = { phase: 'idle', text: '', until: null };
  private readonly now: () => number;

  constructor(private readonly d: EngineDeps) { this.now = d.now ?? Date.now; }

  status(): EngineStatus { return this.current; }

  private set(phase: EngineStatus['phase'], text: string, until: number | null = null) {
    this.current = { phase, text, until };
    this.d.changed();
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

  approve(id: string, edits?: Pick<Details, 'title' | 'description'>) {
    const v = this.waiting(id);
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
    this.d.db.set('approvals', 0);
    this.move(v, 'producing');
    void this.kick();
  }

  discard(id: string) {
    const v = this.waiting(id);
    this.move(v, 'discarded');
    this.tidy(v);
    void this.kick();
  }

  private waiting(id: string): Video {
    const v = this.d.db.video(id);
    if (v?.status !== 'awaiting_approval') throw new Error('This video is not waiting for approval any more.');
    return v;
  }

  // The loop

  private async step(): Promise<boolean> {
    const { db } = this.d;
    const s = db.settings();
    if (!s.onboarded) { this.set('setup', 'Finish setup to begin'); return false; }
    if (s.paused) { this.set('paused', 'Paused'); return false; }
    const wait = db.get<number>('waitUntil') ?? 0;
    if (wait > this.now()) { this.set('waiting', db.get<string>('waitWhy') ?? 'Waiting', wait); return false; }
    const blocked = this.d.blocked();
    if (blocked) { this.set('waiting', blocked); return false; }

    this.abort = new AbortController();
    let active: Video | null = null;
    try {
      if (await this.settle()) return true;
      if (await this.critique()) return true;
      await this.sync();
      if (await this.review()) return true;

      active = db.videos('planned', 'producing', 'describing', 'publishing')[0] ?? null;
      if (active) { await this.advance(active); db.set('failures', 0); return true; }

      if (db.videos('awaiting_approval').length) { this.set('waiting', 'A video is waiting for your approval'); return false; }
      const next = db.videos('scheduled')[0];
      if (next) { this.set('idle', 'The next video is ready and goes out', next.publishAt); return false; }
      await this.plan();
      return true;
    } catch (e) {
      return this.recover(e as Error, active);
    } finally { this.abort = null; }
  }

  private recover(e: Error, active: Video | null): boolean {
    const { db } = this.d;
    if (this.abort?.signal.aborted) return false;
    const wait = (ms: number, why: string) => { db.set('waitUntil', this.now() + ms); db.set('waitWhy', why); this.set('waiting', why, this.now() + ms); return false; };
    if (e instanceof LimitError) return wait(Math.max(MIN, e.until - this.now()), 'Claude\'s usage limit is reached. Work continues');
    if (e instanceof SignedOutError) { this.d.signedOut(); return wait(MIN, 'Claude needs you to sign in again'); }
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
        db.addNotice('info', 'A video was given up on', `"${fresh.title}" failed three times, so Hermes moves on to the next idea. The last problem was: ${e.message}`);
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

  private async plan() {
    const { db } = this.d;
    const s = db.settings();
    this.set('planning', 'Hermes is choosing the next video');
    this.soul(s);
    const made = db.videos('published', 'scheduled', 'awaiting_approval', 'discarded', 'failed');
    const trends = await this.trends(s);
    const rejected: string[] = [];
    for (let i = 0; i < 3; i++) {
      const nudges = db.nudges();
      const brief: Brief = await this.d.hermes.ask(P.planPrompt({
        settings: s, strategy: db.strategy(), lessons: db.lessons(), trends, now: this.now(), rejected, nudges: nudges.map((n) => n.text),
        videos: this.withMetrics(db.videos('published', 'scheduled')),
      }), P.BriefSchema, { signal: this.abort?.signal });
      if (s.format === 'video' || s.format === 'short') brief.format = s.format;
      brief.targetSeconds = P.targetSeconds(brief, s);
      const twin = P.tooClose(brief, made);
      if (twin) { rejected.push(`"${brief.title}" repeats "${twin.details?.title ?? twin.title}"`); continue; }
      const id = randomUUID();
      const v: Video = {
        id, status: 'planned', format: brief.format, title: brief.title, brief, details: null, critique: null, dir: join(this.d.videosDir, id),
        sessionId: null, feedback: null, youtubeId: null, uploadUrl: null, publishAt: null, publishedAt: null, reviewed: [], attempts: 0, error: null,
        createdAt: this.now(), updatedAt: this.now(),
      };
      db.saveVideo(v);
      db.useNudges(nudges.map((n) => n.id), id);
      db.addActivity('hermes', `Planned "${brief.title}"${nudges.length ? ', following your nudge' : ''}`, id);
      return;
    }
    throw new Error('Hermes kept repeating earlier videos.');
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
        copyFileSync(this.d.kit, join(v.dir, 'hydrogen_kit.py'));
        return this.move(v, 'producing');
      case 'producing': return this.produce(v);
      case 'describing': return this.describe(v);
      case 'publishing': return this.publish(v);
    }
  }

  private async produce(v: Video) {
    const { db } = this.d;
    const s = db.settings();
    this.set('producing', v.feedback ? 'Claude is making your change' : 'Claude is making the video');
    const studio = await this.d.studio();
    const craft = studio.craft(v.dir);
    const brief = () => P.producePrompt(v, db.lessons(), this.improvements(), s, craft.map((c) => c.id.replace(/^./, (x) => x.toUpperCase()).replace('craft', 'Craft')));
    let prompt = v.feedback && v.sessionId ? P.changePrompt(v.feedback) : v.sessionId ? P.continuePrompt : brief() + (v.feedback ? `\n\n${P.changePrompt(v.feedback)}` : '');

    for (let round = 0; ; round++) {
      const go = (text: string) => this.d.claude.produce({
        job: { dir: v.dir, format: v.format, targetSeconds: v.brief.targetSeconds, blender: studio.blender, filmcraft: studio.filmcraft, media: studio.media, encoders: studio.encoders, gpu: studio.gpu },
        prompt: text, model: s.model, sessionId: v.sessionId, craft, signal: this.abort!.signal,
        onSession: (id) => { v.sessionId = id; db.saveVideo(v); },
        onActivity: (t) => { db.addActivity('claude', t, v.id); this.d.changed(); },
      });
      try { await go(prompt); } catch (e) {
        // The saved conversation can be gone, after Claude Code was reinstalled for example. The files are still here.
        if (!v.sessionId || !/no conversation found|session.*not found/i.test((e as Error).message)) throw e;
        v.sessionId = null;
        await go(`${brief()}\n\n${v.feedback ? P.changePrompt(v.feedback) : P.continuePrompt}`);
      }
      const report = await checkVideo(studio.media, v.dir, { format: v.format, targetSeconds: v.brief.targetSeconds });
      if (report.ok) break;
      db.addActivity('hydrogen', `The check found: ${report.problems.join(' ')}`, v.id);
      if (round >= 2) throw new Error(report.problems.join(' '));
      prompt = P.fixPrompt(report.problems);
    }
    v.feedback = null;
    v.error = null;
    db.addActivity('claude', 'Finished the video', v.id);
    this.move(v, 'describing');
  }

  /** What Hermes asked Claude to do better, newest video first. */
  private improvements(): string[] {
    return this.d.db.videos('published').filter((v) => v.critique).slice(-3).reverse().flatMap((v) => v.critique!.improvements).slice(0, 10);
  }

  private async describe(v: Video) {
    const { db } = this.d;
    const s = db.settings();
    this.set('describing', 'Hermes is writing the title and description');
    const frames = await this.frames(v);
    const notesFile = join(v.dir, 'notes.md');
    const notes = existsSync(notesFile) ? readFileSync(notesFile, 'utf8').slice(0, 4000) : '';
    v.details = await this.d.hermes.ask(P.detailsPrompt(v, db.lessons(), s, notes, frames), P.DetailsSchema, { signal: this.abort?.signal });
    v.title = v.details.title;
    db.addActivity('hermes', `Titled it "${v.title}"`, v.id);
    // The mode is read again: the owner may have switched while this was running.
    if (db.settings().mode === 'auto') return this.move(v, 'publishing');
    this.move(v, 'awaiting_approval');
    db.addNotice('action', 'A video is ready for you', `"${v.title}" is finished. Watch it and approve it to publish.`, { type: 'review', label: 'Review', videoId: v.id });
  }

  /**
   * What the finished video looks like, in words. Hermes cannot be given pictures from a program,
   * so a separate Claude that had no part in the work describes the frames, and Hermes judges.
   */
  private async frames(v: Video): Promise<string> {
    const { media } = await this.d.studio();
    const out = join(v.dir, 'sheet.jpg');
    const file = join(v.dir, 'final.mp4');
    const words = join(v.dir, 'frames.md');
    if (existsSync(words) && statSync(words).mtimeMs >= statSync(file).mtimeMs) return readFileSync(words, 'utf8');
    await contactSheet(media, file, out, v.brief.targetSeconds);
    const text = (await this.d.claude.look(out, P.LOOK, 'sonnet', this.abort?.signal)).slice(0, 8000);
    writeFileSync(words, text);
    return text;
  }

  /** The next free posting time, or null for right away. */
  nextSlot(): number | null {
    const { db } = this.d;
    const s = db.settings();
    const plan = db.strategy() ?? DEFAULT_STRATEGY;
    const perWeek = s.postsPerWeek ?? plan.postsPerWeek;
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
          file: join(v.dir, 'final.mp4'), details: v.details!, madeForKids: s.madeForKids, language: s.language, publishAt: v.publishAt, uploadUrl: v.uploadUrl, signal: this.abort!.signal,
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
    this.set('learning', 'Hermes is reviewing the animation');
    try {
      v.critique = await this.d.hermes.ask(P.critiquePrompt(v, await this.frames(v)), P.CritiqueSchema, { signal: this.abort?.signal });
    } catch (e) {
      if (!this.abort?.signal.aborted && !(e instanceof LimitError)) db.set(`critique:${v.id}`, (db.get<number>(`critique:${v.id}`) ?? 0) + 1);
      throw e;
    }
    db.saveVideo(v);
    db.addActivity('hermes', `Scored the animation ${v.critique.score}/10. ${v.critique.improvements[0] ?? ''}`, v.id);
    this.tidy(v);
    return true;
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
  async refresh() { if (!this.d.blocked()) await this.sync(true); }

  private async review(): Promise<boolean> {
    const { db, youtube } = this.d;
    const due = db.videos('published').flatMap((v) => {
      const age = (this.now() - (v.publishedAt ?? this.now())) / HOUR;
      const passed = CHECKPOINTS.filter((c) => age >= c && !v.reviewed.includes(c));
      return passed.length ? [{ v, passed, hours: Math.round(age) }] : [];
    }).slice(0, 5);
    if (!due.length) return false;
    this.set('learning', 'Hermes is studying the results');
    await this.sync(true);
    const s = db.settings();
    this.soul(s);
    const detail = [];
    for (const { v, hours } of due) {
      const [retention, comments] = await Promise.all([youtube.retention(v.youtubeId!, v.publishedAt! - DAY), youtube.comments(v.youtubeId!)]);
      const h = db.metricsHistory(v.id);
      const every = Math.max(1, Math.ceil(h.length / 12));
      const growth = h.filter((_, i) => i % every === 0 || i === h.length - 1).map((m) => `${Math.round((m.at - v.publishedAt!) / HOUR)}h:${m.data.views}`).join(' ');
      detail.push({ video: v, hours, metrics: db.latestMetrics(v.id), retention, comments, growth });
    }
    const before = db.strategy();
    const r = await this.d.hermes.ask(P.reviewPrompt({
      settings: s, strategy: before, lessons: db.lessons(), days: db.days(28), now: this.now(), due: detail, videos: this.withMetrics(db.videos('published')),
    }), P.ReviewSchema, { signal: this.abort?.signal });
    db.retireLessons(r.retireLessonIds);
    for (const l of r.lessons) { db.addLesson(l.text, l.evidence, due[0].v.id); db.addActivity('hermes', `Learned: ${l.text}`, due[0].v.id); }
    db.set('strategy', r.strategy);
    if (r.tellTheOwner) db.addNotice('decision', r.tellTheOwner.title, r.tellTheOwner.body);
    for (const { v, passed } of due) { v.reviewed.push(...passed); db.saveVideo(v); }
    this.d.changed();
    return true;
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
    const keep = new Set(['final.mp4', 'thumbnail.png', 'sheet.jpg', 'frames.md', 'notes.md']);
    const walk = (dir: string, top: boolean) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) { walk(p, false); if (!readdirSync(p).length) rmSync(p, { recursive: true }); } else if (!(top && keep.has(e.name)) && extname(e.name) !== '.py') rmSync(p, { force: true });
      }
    };
    try { walk(v.dir, true); } catch { /* A file is still open. It is only disk space. */ }
  }
}
