import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type {
  Activity, ChannelDay, CommentKind, HiddenComment, Lesson, Metrics, Notice, NoticeAction, Nudge, Reference, Settings, Skin, Strategy, Video, VideoStatus,
} from '../shared/types';
import { DEFAULT_SETTINGS, nudgeLength } from '../shared/types';

const SCHEMA = `
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS videos (id TEXT PRIMARY KEY, status TEXT NOT NULL, created_at INTEGER NOT NULL, data TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS videos_status ON videos(status);
CREATE TABLE IF NOT EXISTS metrics (video_id TEXT NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (video_id, at));
CREATE TABLE IF NOT EXISTS days (date TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS lessons (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, text TEXT NOT NULL, evidence TEXT NOT NULL, video_id TEXT, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS notices (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, action TEXT, read INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS activity (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, video_id TEXT, actor TEXT NOT NULL, text TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS comments (id TEXT PRIMARY KEY, version TEXT NOT NULL, state TEXT NOT NULL, hidden_at INTEGER NOT NULL, data TEXT);
CREATE INDEX IF NOT EXISTS comments_state ON comments(state);
CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY, replies INTEGER NOT NULL);
`;

/** `due` is to be hidden, `removed` is gone from YouTube. */
export type CommentState = HiddenComment['state'] | 'ok' | 'due' | 'removed';

/** Up to 1.4.1 there were a color and a background instead of a theme. The closest theme takes their place. */
function withTheme({ accent, background, ...saved }: Partial<Settings> & { accent?: string; background?: string }): Partial<Settings> {
  if (saved.skin || !(accent || background)) return saved;
  const colors: Record<string, Skin> = { teal: 'aurora', aurora: 'aurora', ocean: 'ocean', sunset: 'sunset', rose: 'orchid', orchid: 'orchid', amber: 'ember', ember: 'ember', neon: 'neon', violet: 'cosmos', graphite: 'graphite' };
  const backgrounds: Record<string, Skin> = { neon: 'neon', shapes: 'neon', stars: 'cosmos', aurora: 'aurora' };
  return { ...saved, skin: colors[accent ?? ''] ?? backgrounds[background ?? ''] ?? 'hydrogen' };
}

/** Up to 1.7.0 there was only one backup. */
function withBackups({ fallback, ...saved }: Partial<Settings> & { fallback?: string | null }): Partial<Settings> {
  return fallback && !saved.backups ? { ...saved, backups: [fallback] } : saved;
}

export class Db {
  private readonly db: DatabaseSync;

  constructor(file: string, private readonly now: () => number = Date.now) {
    this.db = new DatabaseSync(file);
    this.db.exec(SCHEMA);
  }

  close() { this.db.close(); }

  /** Writes many things at once: all of them or none. Windows waits for the disk after each write that stands alone, and the whole app with it. */
  together(write: () => void) {
    this.db.exec('BEGIN');
    try { write(); this.db.exec('COMMIT'); } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }

  get<T>(key: string): T | null {
    const row = this.db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined;
    return row ? (JSON.parse(row.value) as T) : null;
  }

  set(key: string, value: unknown) {
    this.db.prepare('INSERT INTO kv VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
  }

  settings(): Settings { return { ...DEFAULT_SETTINGS, ...withBackups(withTheme(this.get<Partial<Settings>>('settings') ?? {})) }; }

  updateSettings(patch: Partial<Settings>): Settings {
    const next = { ...this.settings(), ...patch };
    this.set('settings', next);
    return next;
  }

  strategy(): Strategy | null { return this.get<Strategy>('strategy'); }

  // Nudges: ideas from the owner for the next few videos

  nudges(): Nudge[] { return this.get<Nudge[]>('nudges') ?? []; }

  addNudge(text: string, videos?: number | null): Nudge {
    const n: Nudge = { id: randomUUID(), at: this.now(), text, videoIds: [], ...(videos === undefined ? {} : { videos }) };
    this.set('nudges', [...this.nudges(), n]);
    return n;
  }

  describeNudge(id: string, reference: string) { this.set('nudges', this.nudges().map((n) => (n.id === id ? { ...n, reference } : n))); }

  removeNudge(id: string) { this.set('nudges', this.nudges().filter((n) => n.id !== id)); }

  /** Counts a planned video toward the nudges Hermes saw, and drops the ones that are done. */
  useNudges(ids: string[], videoId: string) {
    this.set('nudges', this.nudges().map((n) => (ids.includes(n.id) ? { ...n, videoIds: [...n.videoIds, videoId] } : n)).filter((n) => n.videoIds.length < (nudgeLength(n) ?? Infinity)));
  }

  // References: other channels whose feel the owner wants

  references(): Reference[] { return this.get<Reference[]>('references') ?? []; }

  addReference(c: Pick<Reference, 'id' | 'title' | 'avatar'>) { this.set('references', [...this.references(), { id: c.id, title: c.title, avatar: c.avatar, at: this.now() }]); }

  /** Does nothing when the owner has removed it in the meantime. */
  updateReference(id: string, patch: Partial<Reference>) { this.set('references', this.references().map((r) => (r.id === id ? { ...r, ...patch } : r))); }

  removeReference(id: string) { this.set('references', this.references().filter((r) => r.id !== id)); }

  // Videos

  saveVideo(v: Video) {
    v.updatedAt = this.now();
    this.db.prepare(
      'INSERT INTO videos VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET status = excluded.status, data = excluded.data',
    ).run(v.id, v.status, v.createdAt, JSON.stringify(v));
  }

  video(id: string): Video | null {
    const row = this.db.prepare('SELECT data FROM videos WHERE id = ?').get(id) as { data: string } | undefined;
    return row ? JSON.parse(row.data) : null;
  }

  videos(...statuses: VideoStatus[]): Video[] {
    const where = statuses.length ? `WHERE status IN (${statuses.map(() => '?').join(',')})` : '';
    const rows = this.db.prepare(`SELECT data FROM videos ${where} ORDER BY created_at, rowid`).all(...statuses) as { data: string }[];
    return rows.map((r) => JSON.parse(r.data));
  }

  // Viewers' comments. Only the words of hidden ones are kept, so the owner can judge the decision.

  /** Remembers that a comment was judged. `hit` is set when it has to be hidden. */
  saveComment(c: Pick<HiddenComment, 'id' | 'videoId' | 'author' | 'text' | 'at'> & { updated: string }, hit: { kind: CommentKind; proof: string; state: CommentState } | null) {
    const data = hit && JSON.stringify({ id: c.id, videoId: c.videoId, author: c.author, text: c.text.slice(0, 2000), at: c.at, kind: hit.kind, proof: hit.proof });
    this.db.prepare('INSERT OR REPLACE INTO comments VALUES (?, ?, ?, ?, ?)').run(c.id, c.updated, hit?.state ?? 'ok', this.now(), data);
  }

  comment(id: string): { version: string; state: CommentState; hiddenAt: number } | null {
    const r = this.db.prepare('SELECT version, state, hidden_at FROM comments WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return r ? { version: String(r.version), state: r.state as CommentState, hiddenAt: Number(r.hidden_at) } : null;
  }

  setCommentState(id: string, state: CommentState, hiddenAt?: number) {
    this.db.prepare('UPDATE comments SET state = ?, hidden_at = COALESCE(?, hidden_at) WHERE id = ?').run(state, hiddenAt ?? null, id);
  }

  private commentRows(where: string, limit: number): HiddenComment[] {
    const rows = this.db.prepare(`SELECT state, hidden_at, data FROM comments WHERE data IS NOT NULL AND ${where} ORDER BY hidden_at DESC, rowid DESC LIMIT ?`).all(limit) as Record<string, unknown>[];
    return rows.map((r) => ({ ...JSON.parse(String(r.data)), state: r.state, hiddenAt: Number(r.hidden_at) }));
  }

  commentsDue(): HiddenComment[] { return this.commentRows("state = 'due'", 1000); }

  hiddenComments(limit = 100): HiddenComment[] { return this.commentRows("state IN ('hidden', 'public', 'failed')", limit); }

  /** Drops the words of comments that were hidden before then. That they were judged stays known. */
  forgetComments(before: number) { this.db.prepare("UPDATE comments SET data = NULL WHERE data IS NOT NULL AND state <> 'due' AND hidden_at < ?").run(before); }

  /** How many replies a comment had when they were last judged. */
  repliesOf(thread: string): number | null { return (this.db.prepare('SELECT replies FROM threads WHERE id = ?').get(thread) as { replies: number } | undefined)?.replies ?? null; }

  saveReplies(thread: string, replies: number) { this.db.prepare('INSERT OR REPLACE INTO threads VALUES (?, ?)').run(thread, replies); }

  // Performance data

  addMetrics(videoId: string, m: Metrics) {
    this.db.prepare('INSERT OR REPLACE INTO metrics VALUES (?, ?, ?)').run(videoId, this.now(), JSON.stringify(m));
  }

  latestMetrics(videoId: string): Metrics | null {
    const row = this.db.prepare('SELECT data FROM metrics WHERE video_id = ? ORDER BY at DESC LIMIT 1').get(videoId) as { data: string } | undefined;
    return row ? JSON.parse(row.data) : null;
  }

  metricsHistory(videoId: string): { at: number; data: Metrics }[] {
    const rows = this.db.prepare('SELECT at, data FROM metrics WHERE video_id = ? ORDER BY at').all(videoId) as { at: number; data: string }[];
    return rows.map((r) => ({ at: r.at, data: JSON.parse(r.data) }));
  }

  saveDays(days: ChannelDay[]) {
    const stmt = this.db.prepare('INSERT OR REPLACE INTO days VALUES (?, ?)');
    for (const d of days) stmt.run(d.date, JSON.stringify(d));
  }

  days(limit = 90): ChannelDay[] {
    const rows = this.db.prepare('SELECT data FROM days ORDER BY date DESC LIMIT ?').all(limit) as { data: string }[];
    return rows.map((r) => JSON.parse(r.data)).reverse();
  }

  // Lessons

  addLesson(text: string, evidence: string, videoId: string | null) {
    this.db.prepare('INSERT INTO lessons (at, text, evidence, video_id) VALUES (?, ?, ?, ?)').run(this.now(), text, evidence, videoId);
  }

  retireLessons(ids: number[]) {
    const stmt = this.db.prepare('UPDATE lessons SET active = 0 WHERE id = ?');
    for (const id of ids) stmt.run(id);
  }

  lessons(limit = 40): Lesson[] {
    const rows = this.db.prepare('SELECT * FROM lessons WHERE active = 1 ORDER BY at DESC, id DESC LIMIT ?').all(limit) as Record<string, unknown>[];
    return rows.map((r) => ({ id: Number(r.id), at: Number(r.at), text: String(r.text), evidence: String(r.evidence), videoId: r.video_id as string | null }));
  }

  // Notices and activity

  addNotice(kind: Notice['kind'], title: string, body: string, action: NoticeAction | null = null): Notice {
    const at = this.now();
    const { lastInsertRowid } = this.db.prepare('INSERT INTO notices (at, kind, title, body, action) VALUES (?, ?, ?, ?, ?)')
      .run(at, kind, title, body, action ? JSON.stringify(action) : null);
    return { id: Number(lastInsertRowid), at, kind, title, body, action, read: false };
  }

  notices(limit = 50): Notice[] {
    const rows = this.db.prepare('SELECT * FROM notices ORDER BY id DESC LIMIT ?').all(limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: Number(r.id), at: Number(r.at), kind: r.kind as Notice['kind'], title: String(r.title), body: String(r.body),
      action: r.action ? JSON.parse(String(r.action)) : null, read: Boolean(r.read),
    }));
  }

  markNoticesRead(ids?: number[]) {
    if (!ids) { this.db.exec('UPDATE notices SET read = 1'); return; }
    const stmt = this.db.prepare('UPDATE notices SET read = 1 WHERE id = ?');
    for (const id of ids) stmt.run(id);
  }

  addActivity(actor: Activity['actor'], text: string, videoId: string | null = null) {
    this.db.prepare('INSERT INTO activity (at, video_id, actor, text) VALUES (?, ?, ?, ?)').run(this.now(), videoId, actor, text);
    this.db.exec('DELETE FROM activity WHERE id <= (SELECT MAX(id) FROM activity) - 2000');
  }

  /** Everything that was done for one video, oldest first. */
  activityOf(videoId: string): Pick<Activity, 'at' | 'actor' | 'text'>[] {
    const rows = this.db.prepare('SELECT at, actor, text FROM activity WHERE video_id = ? ORDER BY id').all(videoId) as Record<string, unknown>[];
    return rows.map((r) => ({ at: Number(r.at), actor: r.actor as Activity['actor'], text: String(r.text) }));
  }

  activity(limit = 40): Activity[] {
    const rows = this.db.prepare('SELECT * FROM activity ORDER BY id DESC LIMIT ?').all(limit) as Record<string, unknown>[];
    return rows.map((r) => ({ id: Number(r.id), at: Number(r.at), videoId: r.video_id as string | null, actor: r.actor as Activity['actor'], text: String(r.text) }));
  }
}
