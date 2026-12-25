import type { LibraryItem, Metrics } from '../shared/types';
import type { Db } from './db';
import type { Upload, YouTube } from './youtube';

const HOUR = 3_600_000;
const FRESH = 10 * 60_000;
/** A YouTube Short can be longer, but YouTube's data does not say which videos are Shorts. */
const SHORT_SECONDS = 61;

const key = (youtubeId: string) => `yt:${youtubeId}`;

export async function refreshLibrary(db: Db, youtube: Pick<YouTube, 'uploads' | 'videoMetrics'>, now = Date.now()): Promise<void> {
  const saved = db.get<{ at: number; items: Upload[] }>('uploads');
  if (saved && now - saved.at < FRESH) return;
  // YouTube still lists a deleted video for a little while.
  const gone = new Set(db.get<string[]>('deletedPosts') ?? []);
  const items = (await youtube.uploads()).filter((i) => !gone.has(i.id));
  const metrics = await youtube.videoMetrics(items.map((i) => i.id), Math.min(now, ...items.map((i) => i.publishedAt)) - 24 * HOUR);
  for (const [id, m] of metrics) db.addMetrics(key(id), m);
  db.set('uploads', { at: now, items });
}

/** Takes a deleted video out of the lists. Its idea is remembered, so Hermes does not plan the same thing again. */
export function forgetPost(db: Db, youtubeId: string) {
  const saved = db.get<{ at: number; items: Upload[] }>('uploads');
  if (saved) db.set('uploads', { ...saved, items: saved.items.filter((i) => i.id !== youtubeId) });
  db.set('deletedPosts', [...(db.get<string[]>('deletedPosts') ?? []), youtubeId].slice(-200));
  const v = db.videos('published', 'scheduled').find((x) => x.youtubeId === youtubeId);
  if (!v) return;
  v.status = 'discarded';
  db.saveVideo(v);
  db.addActivity('hydrogen', `You deleted "${v.title}" from YouTube`, v.id);
}

/** The title of a post, when Hydrogen knows it. */
export function postTitle(db: Db, youtubeId: string): string | null {
  return db.get<{ items: Upload[] }>('uploads')?.items.find((i) => i.id === youtubeId)?.title ?? db.videos('published').find((v) => v.youtubeId === youtubeId)?.title ?? null;
}

export function readLibrary(db: Db, now = Date.now()): LibraryItem[] {
  const made = new Map(db.videos('published').filter((v) => v.youtubeId).map((v) => [v.youtubeId!, v]));
  const uploads = db.get<{ items: Upload[] }>('uploads')?.items ?? [];
  const listed = new Set(uploads.map((u) => u.id));
  const rows: Upload[] = [
    // Published by Hydrogen a moment ago, so not in the last answer from YouTube.
    ...[...made.values()].filter((v) => !listed.has(v.youtubeId!)).map((v) => ({ id: v.youtubeId!, title: v.title, publishedAt: v.publishedAt!, seconds: v.brief.targetSeconds, thumbnail: '' })),
    ...uploads,
  ];
  const items = rows.map((u): LibraryItem => {
    const v = made.get(u.id);
    const log = [...db.metricsHistory(key(u.id)), ...(v ? db.metricsHistory(v.id) : [])].sort((a, b) => a.at - b.at);
    const metrics: Metrics = log.at(-1)?.data ?? { views: 0, likes: 0, comments: 0 };
    const speed = velocity(log.map((l) => ({ at: l.at, views: l.data.views })), u.publishedAt, now);
    const every = Math.max(1, Math.ceil(log.length / 24));
    return {
      youtubeId: u.id, videoId: v?.id ?? null, title: u.title, format: v?.format ?? (u.seconds > 0 && u.seconds <= SHORT_SECONDS ? 'short' : 'video'),
      publishedAt: u.publishedAt, seconds: u.seconds, thumbnail: u.thumbnail, metrics,
      history: log.filter((_, i) => i % every === 0 || i === log.length - 1).map((l) => ({ at: l.at, views: l.data.views })),
      ...speed, engagement: metrics.views > 0 ? ((metrics.likes + metrics.comments) / metrics.views) * 100 : null, timesUsual: null, score: null,
    };
  });
  return compare(items, now);
}

/** Views per hour over the last two days of readings, or since publishing when there are too few. */
export function velocity(log: { at: number; views: number }[], publishedAt: number, now: number): Pick<LibraryItem, 'viewsPerHour' | 'recent'> {
  const last = log.at(-1);
  if (!last) return { viewsPerHour: 0, recent: false };
  const first = log.find((l) => l.at >= last.at - 48 * HOUR);
  if (first && now - last.at < 24 * HOUR && last.at - first.at >= HOUR) return { viewsPerHour: Math.max(0, (last.views - first.views) / ((last.at - first.at) / HOUR)), recent: true };
  return { viewsPerHour: last.views / Math.max(1, (last.at - publishedAt) / HOUR), recent: false };
}

/** The share of `all` that `value` beats, counting ties as half. */
function standing(value: number, all: number[]): number {
  return (all.filter((x) => x < value).length + (all.filter((x) => x === value).length - 1) / 2) / (all.length - 1);
}

/**
 * Compares each video with the others of its format on this channel. The score is the average standing in
 * views per day, share watched, engagement and click rate. Measures YouTube did not give are left out, never guessed.
 */
export function compare(items: LibraryItem[], now: number): LibraryItem[] {
  const measures: ((i: LibraryItem) => number | null | undefined)[] = [
    (i) => i.metrics.views / Math.max(1, (now - i.publishedAt) / (24 * HOUR)), (i) => i.metrics.averageViewPercentage, (i) => i.engagement, (i) => i.metrics.clickRate,
  ];
  return items.map((item) => {
    const peers = items.filter((x) => x.format === item.format);
    if (peers.length < 3) return item;
    const views = peers.map((p) => p.metrics.views).sort((a, b) => a - b);
    const middle = views.length % 2 ? views[(views.length - 1) / 2] : (views[views.length / 2 - 1] + views[views.length / 2]) / 2;
    const parts = measures.flatMap((m) => {
      const mine = m(item);
      const all = peers.map(m).filter((x): x is number => typeof x === 'number');
      return typeof mine === 'number' && all.length >= 3 ? [standing(mine, all)] : [];
    });
    return { ...item, timesUsual: middle > 0 ? item.metrics.views / middle : null, score: parts.length ? Math.round((parts.reduce((a, b) => a + b, 0) / parts.length) * 100) : null };
  });
}
