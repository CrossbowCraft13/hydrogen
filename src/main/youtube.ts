import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, openAsBlob, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Channel, ChannelDay, Details, Metrics } from '../shared/types';

export interface GoogleClient { id: string; secret: string }
export interface Tokens { access: string; refresh: string; expires: number }

export interface TokenStore {
  client(): GoogleClient | null;
  tokens(): Tokens | null;
  save(tokens: Tokens | null): void;
}

export interface Endpoints { auth: string; token: string; api: string; upload: string; analytics: string; revoke: string }

export const GOOGLE: Endpoints = {
  auth: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  revoke: 'https://oauth2.googleapis.com/revoke',
  api: 'https://www.googleapis.com/youtube/v3',
  upload: 'https://www.googleapis.com/upload/youtube/v3',
  analytics: 'https://youtubeanalytics.googleapis.com/v2',
};

const REQUIRED = ['https://www.googleapis.com/auth/youtube.force-ssl', 'https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/yt-analytics.readonly'];
const SCOPES = [...REQUIRED, 'https://www.googleapis.com/auth/yt-analytics-monetary.readonly'];

export class YouTubeError extends Error {
  constructor(message: string, readonly status: number, readonly reason: string) { super(message); }
  /** Worth trying again later without anyone doing anything. */
  get temporary() { return this.status >= 500 || this.status === 429 || this.status === 0 || /quota|rateLimit|uploadLimit/i.test(this.reason); }
}

/** The saved Google sign-in no longer works. */
export class ReconnectError extends Error { constructor() { super('YouTube needs to be connected again.'); } }

export interface UploadRequest {
  file: string;
  details: Details;
  madeForKids: boolean;
  language: string;
  /** Null publishes as soon as the upload finishes. */
  publishAt: number | null;
  /** An unfinished upload to continue, so a restart never posts a video twice. */
  uploadUrl: string | null;
  onUploadUrl: (url: string) => void;
  onProgress: (fraction: number) => void;
  signal: AbortSignal;
}

export interface Upload { id: string; title: string; publishedAt: number; seconds: number; thumbnail: string }

/** One comment of a viewer. `parent` is the text it replies to. `updated` changes when it is edited. */
export interface Comment { id: string; videoId: string; author: string; authorId: string; text: string; at: number; updated: string; parent: string | null }
/** A comment with the replies that YouTube sends along, which are not always all of them. The comment itself comes first. */
export interface Thread { id: string; videoId: string; replies: number; comments: Comment[] }

export interface TrendItem { title: string; channel: string; views: number; publishedAt: string; seconds: number }

/** Reads Google's downloaded client file, or returns null when it is not one for a desktop app. */
export function parseClient(json: string): GoogleClient | null {
  try {
    const c = JSON.parse(json).installed;
    return typeof c?.client_id === 'string' && typeof c?.client_secret === 'string' ? { id: c.client_id, secret: c.client_secret } : null;
  } catch { return null; }
}

const day = (t: number) => new Date(t).toISOString().slice(0, 10);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const CHUNK = 16 * 1024 * 1024;

/** 'PT1H2M3S' to seconds. */
export function isoSeconds(d: string): number {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(d);
  return m ? Number(m[1] ?? 0) * 86400 + Number(m[2] ?? 0) * 3600 + Number(m[3] ?? 0) * 60 + Number(m[4] ?? 0) : 0;
}

/** Fits text to YouTube's rules, which reject the whole upload when broken. */
export function cleanDetails(d: Details): Details {
  const strip = (s: string) => s.replace(/[<>]/g, '');
  const cut = (s: string, n: number) => [...s].length > n ? `${[...s].slice(0, n - 1).join('')}…` : s;
  let budget = 480;
  const tags = [...new Set(d.tags.map((t) => strip(t).replaceAll(',', ' ').trim()).filter((t) => t.length > 1 && t.length <= 100))].filter((t) => {
    budget -= t.length + 1 + (t.includes(' ') ? 2 : 0);
    return budget >= 0;
  });
  let description = strip(d.description).trim();
  while (Buffer.byteLength(description) > 4900) description = description.slice(0, -50);
  return { ...d, title: cut(strip(d.title).trim(), 100), description, tags };
}

/** The channel that a text names, as @handle or as a link, or null. */
export function channelIn(text: string): string | null {
  const link = /youtube\.com\/(?:channel\/(UC[\w-]{20,24})|(?:c\/|user\/)?(@?[\w.-]{3,40}))/i.exec(text);
  if (link) { const name = link[1] ?? link[2]; return link[1] ? name : /^(watch|shorts|playlist|feed|results|channel)$/i.test(name) ? null : `@${name.replace(/^@/, '')}`; }
  return /(?:^|[\s("'])(@[\w.-]{3,30})/.exec(text)?.[1].replace(/[.-]+$/, '') ?? null;
}

/**
 * Every channel in a pasted list of links and @names, ready for `find`, and the parts that are neither.
 * A link to a video stands for the channel that made it.
 */
export function channelsIn(text: string): { found: string[]; unclear: string[] } {
  const found = new Set<string>();
  const unclear: string[] = [];
  for (const raw of text.split(/[\s,;]+/)) {
    const part = raw.replace(/^[("'<\[]+|[)"'>\].]+$/g, '');
    if (!part) continue;
    let plain = part;
    try { plain = decodeURIComponent(part); } catch { /* Not encoded. */ }
    const video = /(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:[^#]*&)?v=|shorts\/|live\/|embed\/))([\w-]{11})(?![\w-])/i.exec(plain);
    const page = /^(?:https?:\/\/)?(?:\w+\.)?youtube\.com\/(channel\/|c\/|user\/|@)([^/?#]+)/i.exec(plain);
    const kind = page?.[1].toLowerCase();
    const id = kind === 'channel/' ? page![2] : plain;
    if (video) found.add(`video:${video[1]}`);
    else if (/^UC[\w-]{22}$/.test(id)) found.add(id);
    else if (page && kind !== 'channel/') found.add(kind === 'user/' ? `user:${page[2]}` : `@${page[2].replace(/^@/, '')}`);
    else if (/^@[\p{L}\p{M}\p{N}_.·-]{3,30}$/u.test(plain)) found.add(plain);
    else unclear.push(part);
  }
  return { found: [...found], unclear };
}

/** What can be learned about another channel from outside. The pictures are files that belong to the caller. */
export interface Feel {
  length: string;
  /** The titles that got the most views lately. */
  titles: string[];
  pictures: string[];
  /** True when the pictures are rows of four: a video's preview picture, then three moments from inside it. */
  inside: boolean;
}

/** The usual length in words. A channel with both Shorts and long videos has two. */
export function usualLength(seconds: number[]): string {
  const middle = (list: number[]) => { const n = [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]; return n < 120 ? `${n} seconds` : `${Math.round(n / 60)} minutes`; };
  const short = seconds.filter((s) => s <= 180);
  const long = seconds.filter((s) => s > 180);
  if (!seconds.length) return 'unknown';
  const mixed = Math.min(short.length, long.length) >= seconds.length * .2;
  return mixed ? `${middle(short)} for its short ones, ${middle(long)} for the others` : middle(seconds);
}

/** Saves pictures into a new folder. Those that do not load are null. */
async function download(urls: string[]): Promise<(string | null)[]> {
  const dir = mkdtempSync(join(tmpdir(), 'hydrogen-study-'));
  const files = await Promise.all(urls.map(async (url, n) => {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (!r.ok) return null;
      const file = join(dir, `${n}.jpg`);
      writeFileSync(file, Buffer.from(await r.arrayBuffer()));
      return file;
    } catch { return null; }
  }));
  if (files.every((f) => f === null)) rmSync(dir, { recursive: true, force: true });
  return files;
}

export class YouTube {
  private refreshing: Promise<string> | null = null;

  constructor(private readonly store: TokenStore, private readonly at: Endpoints = GOOGLE) {}

  get connected() { return Boolean(this.store.tokens()); }

  /** Google's sign-in in the user's own browser, returning to a one-time local address. */
  async connect(openUrl: (url: string) => void, signal: AbortSignal): Promise<void> {
    const client = this.store.client();
    if (!client) throw new Error('Hydrogen has no Google key yet.');
    const verifier = randomBytes(48).toString('base64url');
    const state = randomBytes(24).toString('base64url');
    const server = createServer();
    try {
      await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
      const redirect = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      const code = new Promise<string>((resolve, reject) => {
        const stop = () => reject(new Error('The sign-in was cancelled.'));
        signal.addEventListener('abort', stop, { once: true });
        setTimeout(() => reject(new Error('The sign-in was not finished in time.')), 10 * 60_000).unref();
        server.on('request', (req, res) => {
          const q = new URL(req.url ?? '/', redirect).searchParams;
          const good = q.get('state') === state && q.has('code');
          if (!good && !q.has('error')) { res.statusCode = 404; res.end(); return; }
          res.setHeader('content-type', 'text/html; charset=utf-8');
          res.end(`<!doctype html><title>Hydrogen</title><body style="font:16px system-ui;display:grid;place-content:center;height:90vh;text-align:center"><p>${good ? 'YouTube is connected. You can close this tab and go back to Hydrogen.' : 'YouTube was not connected. Go back to Hydrogen to try again.'}</p>`);
          good ? resolve(q.get('code')!) : reject(new Error('Google did not grant access.'));
        });
      });
      openUrl(`${this.at.auth}?${new URLSearchParams({
        client_id: client.id, redirect_uri: redirect, response_type: 'code', scope: SCOPES.join(' '), state,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
        access_type: 'offline', prompt: 'consent select_account',
      })}`);
      const t = await this.tokenRequest({ code: await code, code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: redirect });
      const granted = String(t.scope ?? '').split(' ');
      if (!REQUIRED.every((s) => granted.includes(s))) throw new Error('Some permissions were left unticked. Connect again and tick every box.');
      if (!t.refresh_token) throw new Error('Google did not return a lasting sign-in. Try again.');
      this.store.save({ access: t.access_token, refresh: t.refresh_token, expires: Date.now() + t.expires_in * 1000 });
    } finally { server.close(); server.closeAllConnections(); }
  }

  /** Google withdraws every sign-in of the same account at once, so `revoke` is only for the last channel. */
  async disconnect(revoke = true) {
    const t = this.store.tokens();
    this.store.save(null);
    if (t && revoke) await fetch(`${this.at.revoke}?token=${encodeURIComponent(t.refresh)}`, { method: 'POST' }).catch(() => {});
  }

  private async tokenRequest(params: Record<string, string>) {
    const client = this.store.client();
    if (!client) throw new Error('Hydrogen has no Google key yet.');
    const r = await fetch(this.at.token, { method: 'POST', body: new URLSearchParams({ client_id: client.id, client_secret: client.secret, ...params }) })
      .catch((e) => { throw new YouTubeError(`Google could not be reached: ${e.message}`, 0, 'network'); });
    const body = await r.json().catch(() => ({}));
    if (r.ok) return body;
    if (body.error === 'invalid_grant' || body.error === 'invalid_client') throw new ReconnectError();
    throw new YouTubeError(body.error_description ?? 'Google refused the sign-in.', r.status, body.error ?? '');
  }

  private async access(): Promise<string> {
    const t = this.store.tokens();
    if (!t) throw new ReconnectError();
    if (t.expires - Date.now() > 120_000) return t.access;
    this.refreshing ??= this.tokenRequest({ refresh_token: t.refresh, grant_type: 'refresh_token' })
      .then((n) => { this.store.save({ access: n.access_token, refresh: n.refresh_token ?? t.refresh, expires: Date.now() + n.expires_in * 1000 }); return n.access_token as string; })
      .finally(() => { this.refreshing = null; });
    return this.refreshing;
  }

  private async send(url: string, init: RequestInit & { duplex?: 'half' } = {}): Promise<Response> {
    const auth = `Bearer ${await this.access()}`;
    const ask = () => fetch(url, { ...init, headers: { ...(init.headers as Record<string, string>), authorization: auth } });
    // A connection that was open may have run out meanwhile, such as after sleep. Reading can simply be asked again, over a new one. Changes cannot, because the first may have arrived.
    const reads = !init.method || init.method === 'GET';
    try { return await ask().catch((e) => { if (!reads || init.signal?.aborted) throw e; return ask(); }); } catch (e) {
      if (init.signal?.aborted) throw new Error('Stopped');
      throw new YouTubeError(`YouTube could not be reached: ${(e as Error).message}`, 0, 'network');
    }
  }

  private async fail(r: Response): Promise<never> {
    const body = await r.json().catch(() => ({}));
    if (r.status === 401) throw new ReconnectError();
    const reason = body.error?.errors?.[0]?.reason ?? body.error?.status ?? '';
    throw new YouTubeError(String(body.error?.message ?? `YouTube answered ${r.status}.`).replace(/<[^>]+>/g, ''), r.status, reason);
  }

  private async json<T = any>(url: string, init?: RequestInit): Promise<T> {
    const r = await this.send(url, init);
    return r.ok ? ((await r.json().catch(() => ({}))) as T) : this.fail(r);
  }

  private get<T = any>(path: string, params: Record<string, string>) { return this.json<T>(`${this.at.api}/${path}?${new URLSearchParams(params)}`); }

  // Channel

  /** Null when this Google account has no channel yet. */
  async channel(): Promise<Channel | null> {
    const c = (await this.get('channels', { part: 'snippet,statistics', mine: 'true' })).items?.[0];
    return c ? {
      id: c.id, title: c.snippet.title, description: c.snippet.description ?? '', avatar: c.snippet.thumbnails?.medium?.url ?? c.snippet.thumbnails?.default?.url ?? '',
      subscribers: Number(c.statistics.subscriberCount ?? 0), views: Number(c.statistics.viewCount ?? 0), videoCount: Number(c.statistics.videoCount ?? 0),
    } : null;
  }

  /** YouTube's API cannot change a channel's name or profile picture. Those stay in YouTube Studio. */
  async updateChannel(id: string, patch: { description: string; keywords: string[]; language: string }) {
    const current = (await this.get('channels', { part: 'brandingSettings', id })).items?.[0]?.brandingSettings?.channel ?? {};
    const keywords = patch.keywords.map((k) => (k.includes(' ') ? `"${k}"` : k)).join(' ').slice(0, 490);
    await this.json(`${this.at.api}/channels?part=brandingSettings`, {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, brandingSettings: { channel: { ...current, description: patch.description.replace(/[<>]/g, '').slice(0, 1000), keywords, defaultLanguage: patch.language } } }),
    });
  }

  async setBanner(file: string) {
    const body = readFileSync(file);
    if (body.length > 6 * 1024 * 1024) throw new Error('A banner can be at most 6 MB.');
    await this.json(`${this.at.upload}/channelBanners/insert?uploadType=media`, { method: 'POST', headers: { 'content-type': file.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg' }, body });
  }

  // Publishing

  async upload(u: UploadRequest): Promise<string> {
    const size = statSync(u.file).size;
    let url = u.uploadUrl;
    let offset = 0;
    if (url) {
      const state = await this.uploadState(url, size);
      if (typeof state === 'string') return state;
      if (state === null) url = null; else offset = state;
    }
    if (!url) {
      const d = cleanDetails(u.details);
      const r = await this.send(`${this.at.upload}/videos?uploadType=resumable&part=snippet,status`, {
        method: 'POST',
        headers: { 'content-type': 'application/json; charset=utf-8', 'x-upload-content-type': 'video/mp4', 'x-upload-content-length': String(size) },
        body: JSON.stringify({
          snippet: { title: d.title, description: d.description, tags: d.tags, categoryId: d.categoryId, defaultLanguage: u.language, defaultAudioLanguage: u.language },
          status: {
            privacyStatus: u.publishAt ? 'private' : 'public',
            ...(u.publishAt ? { publishAt: new Date(u.publishAt).toISOString() } : {}),
            selfDeclaredMadeForKids: u.madeForKids, containsSyntheticMedia: d.realisticSyntheticContent, embeddable: true,
          },
        }),
      });
      if (!r.ok) await this.fail(r);
      url = r.headers.get('location');
      if (!url) throw new YouTubeError('YouTube did not start the upload.', 502, '');
      u.onUploadUrl(url);
    }

    const blob = await openAsBlob(u.file);
    for (let tries = 0; ;) {
      if (u.signal.aborted) throw new Error('Stopped');
      const end = Math.min(offset + CHUNK, size);
      let r: Response | null = null;
      try {
        r = await this.send(url, { method: 'PUT', headers: { 'content-range': `bytes ${offset}-${end - 1}/${size}` }, body: blob.slice(offset, end), signal: u.signal });
      } catch (e) { if (!(e instanceof YouTubeError) || ++tries > 6) throw e; }
      if (r?.ok) return (await r.json()).id;
      if (r?.status === 308) {
        const next = Number(r.headers.get('range')?.split('-')[1] ?? -1) + 1;
        if (next > offset) tries = 0; else if (++tries > 6) throw new YouTubeError('The upload stopped moving.', 503, '');
        offset = next;
        u.onProgress(offset / size);
        continue;
      }
      if (r && r.status < 500 && r.status !== 429) await this.fail(r);
      if (r && ++tries > 6) await this.fail(r);
      await sleep(Math.min(1000 * 2 ** tries, 60_000));
      const state = await this.uploadState(url, size).catch(() => offset);
      if (typeof state === 'string') return state;
      if (state === null) throw new YouTubeError('The upload expired.', 503, 'expired');
      offset = state;
    }
  }

  /** The finished video's id, how many bytes have arrived, or null when the upload no longer exists. */
  private async uploadState(url: string, size: number): Promise<string | number | null> {
    const r = await this.send(url, { method: 'PUT', headers: { 'content-range': `bytes */${size}` } });
    if (r.ok) return (await r.json()).id;
    if (r.status === 308) return Number(r.headers.get('range')?.split('-')[1] ?? -1) + 1;
    if (r.status === 404 || r.status === 410) return null;
    return this.fail(r);
  }

  async setThumbnail(videoId: string, file: string) {
    await this.json(`${this.at.upload}/thumbnails/set?videoId=${encodeURIComponent(videoId)}&uploadType=media`, {
      method: 'POST', headers: { 'content-type': file.endsWith('.png') ? 'image/png' : 'image/jpeg' }, body: readFileSync(file),
    });
  }

  /** What YouTube says about a video now. Null when it was deleted. */
  async videoState(id: string): Promise<{ privacy: string; failure: string | null } | null> {
    const v = (await this.get('videos', { part: 'status', id })).items?.[0];
    return v ? { privacy: v.status.privacyStatus, failure: v.status.rejectionReason ?? v.status.failureReason ?? null } : null;
  }

  // Data

  async videoMetrics(ids: string[], since: number): Promise<Map<string, Metrics>> {
    const out = new Map<string, Metrics>();
    if (!ids.length) return out;
    for (let i = 0; i < ids.length; i += 50) {
      const batch = ids.slice(i, i + 50);
      for (const v of (await this.get('videos', { part: 'statistics', id: batch.join(',') })).items ?? []) {
        out.set(v.id, { views: Number(v.statistics.viewCount ?? 0), likes: Number(v.statistics.likeCount ?? 0), comments: Number(v.statistics.commentCount ?? 0) });
      }
      const merge = async (names: Partial<Record<string, keyof Metrics>>) => {
        for (const row of await this.report(Object.keys(names), { dimensions: 'video', filters: `video==${batch.join(',')}`, maxResults: '200' }, since)) {
          const m = out.get(String(row.video));
          if (m) for (const [k, to] of Object.entries(names)) m[to!] = Number(row[k] ?? 0);
        }
      };
      await merge({ estimatedMinutesWatched: 'minutesWatched', averageViewPercentage: 'averageViewPercentage', averageViewDuration: 'averageViewDuration', subscribersGained: 'subscribersGained' });
      // Not every channel has these: revenue needs the Partner Program. Missing numbers are left out, never shown as zero.
      await merge({ videoThumbnailImpressions: 'impressions', videoThumbnailImpressionsClickRate: 'clickRate' }).catch(ignoreRefusal);
      await merge({ estimatedRevenue: 'revenue' }).catch(ignoreRefusal);
    }
    return out;
  }

  async channelDays(days: number): Promise<ChannelDay[]> {
    const since = Date.now() - days * 86_400_000;
    const rows = await this.report(['views', 'estimatedMinutesWatched', 'subscribersGained', 'subscribersLost'], { dimensions: 'day', sort: 'day' }, since);
    const money = await this.report(['estimatedRevenue'], { dimensions: 'day', sort: 'day' }, since).catch(ignoreRefusal);
    const revenue = money ? new Map(money.map((r) => [String(r.day), Number(r.estimatedRevenue)])) : null;
    return rows.map((r) => ({
      date: String(r.day), views: Number(r.views), minutes: Number(r.estimatedMinutesWatched),
      subscribers: Number(r.subscribersGained) - Number(r.subscribersLost), revenue: revenue ? revenue.get(String(r.day)) ?? 0 : null,
    }));
  }

  /** Where viewers leave: up to 20 evenly spaced points of [position 0..1, share still watching]. */
  async retention(id: string, since: number): Promise<[number, number][]> {
    const rows = await this.report(['audienceWatchRatio'], { dimensions: 'elapsedVideoTimeRatio', filters: `video==${id}` }, since).catch(ignoreRefusal);
    return (rows ?? []).filter((_, i) => i % 5 === 0).map((r) => [Number(r.elapsedVideoTimeRatio), Number(r.audienceWatchRatio)]);
  }

  private async report(metrics: string[], params: Record<string, string>, since: number): Promise<Record<string, unknown>[]> {
    const r = await this.json(`${this.at.analytics}/reports?${new URLSearchParams({ ids: 'channel==MINE', startDate: day(since), endDate: day(Date.now()), metrics: metrics.join(','), ...params })}`);
    const names = (r.columnHeaders ?? []).map((h: { name: string }) => h.name);
    return (r.rows ?? []).map((row: unknown[]) => Object.fromEntries(row.map((v, i) => [names[i], v])));
  }

  async comments(id: string): Promise<string[]> {
    const r = await this.get('commentThreads', { part: 'snippet', videoId: id, order: 'relevance', maxResults: '30', textFormat: 'plainText' }).catch(ignoreRefusal);
    return (r?.items ?? []).map((c: any) => String(c.snippet.topLevelComment.snippet.textDisplay).slice(0, 300));
  }

  /** The newest comments on all videos of a channel, in pages of 100. */
  async threads(channelId: string, pages: number): Promise<Thread[]> {
    const out: Thread[] = [];
    let page: string | undefined = '';
    for (let n = 0; n < pages && page !== undefined; n++) {
      let r;
      try {
        r = await this.get('commentThreads', { part: 'snippet,replies', allThreadsRelatedToChannelId: channelId, order: 'time', maxResults: '100', textFormat: 'plainText', ...(page ? { pageToken: page } : {}) });
      } catch (e) {
        if (e instanceof YouTubeError && e.reason === 'commentsDisabled') return out;
        throw e;
      }
      for (const t of r.items ?? []) {
        const { videoId, topLevelComment: top } = t.snippet;
        if (!videoId) continue;
        const first = readComment(top, videoId, null);
        out.push({ id: t.id, videoId, replies: Number(t.snippet.totalReplyCount ?? 0), comments: [first, ...(t.replies?.comments ?? []).map((c: any) => readComment(c, videoId, first.text))] });
      }
      page = r.nextPageToken;
    }
    return out;
  }

  /** The replies to one comment, up to 500. */
  async replies(thread: string, videoId: string, parent: string): Promise<Comment[]> {
    const out: Comment[] = [];
    let page: string | undefined = '';
    for (let n = 0; n < 5 && page !== undefined; n++) {
      const r: any = await this.get('comments', { part: 'snippet', parentId: thread, maxResults: '100', textFormat: 'plainText', ...(page ? { pageToken: page } : {}) });
      out.push(...(r.items ?? []).map((c: any) => readComment(c, videoId, parent)));
      page = r.nextPageToken;
    }
    return out;
  }

  /** Hides comments from viewers, shows them again, or rejects them. At most 50 at a time. */
  async moderate(ids: string[], status: 'heldForReview' | 'published' | 'rejected'): Promise<void> {
    await this.json(`${this.at.api}/comments/setModerationStatus?${new URLSearchParams({ id: ids.join(','), moderationStatus: status })}`, { method: 'POST' });
  }

  /** The channel's public videos, newest first, including those made without Hydrogen. */
  async uploads(max = 200): Promise<Upload[]> {
    const list = (await this.get('channels', { part: 'contentDetails', mine: 'true' })).items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
    if (!list) return [];
    const ids: string[] = [];
    for (let page: string | undefined = ''; page !== undefined && ids.length < max;) {
      let r;
      try { r = await this.get('playlistItems', { part: 'contentDetails', playlistId: list, maxResults: '50', ...(page ? { pageToken: page } : {}) }); } catch (e) {
        if (e instanceof YouTubeError && e.status === 404) break; // A channel without videos has no such list yet.
        throw e;
      }
      ids.push(...(r.items ?? []).map((i: any) => i.contentDetails.videoId));
      page = r.nextPageToken;
    }
    const out: Upload[] = [];
    for (let i = 0; i < ids.length; i += 50) {
      const r = await this.get('videos', { part: 'snippet,contentDetails,status', id: ids.slice(i, i + 50).join(',') });
      for (const v of r.items ?? []) if (v.status.privacyStatus === 'public') out.push({
        id: v.id, title: v.snippet.title, publishedAt: Date.parse(v.snippet.publishedAt), seconds: isoSeconds(v.contentDetails?.duration ?? ''),
        thumbnail: v.snippet.thumbnails?.maxres?.url ?? v.snippet.thumbnails?.high?.url ?? v.snippet.thumbnails?.medium?.url ?? '',
      });
    }
    return out;
  }

  /** What people are watching in this niche lately. Searches have a small daily allowance, so call this sparingly. */
  /** The newest videos of any channel, with their preview pictures. For learning a look, never for copying content. */
  async study(who: string): Promise<{ titles: string[]; seconds: number; pictures: string[] } | null> {
    const c = (await this.get('channels', { part: 'contentDetails', ...(who.startsWith('@') ? { forHandle: who } : { id: who }) })).items?.[0];
    const list = c?.contentDetails?.relatedPlaylists?.uploads;
    if (!list) return null;
    const ids = ((await this.get('playlistItems', { part: 'contentDetails', playlistId: list, maxResults: '12' })).items ?? []).map((i: any) => i.contentDetails.videoId as string);
    if (!ids.length) return null;
    const items = ((await this.get('videos', { part: 'snippet,contentDetails', id: ids.join(',') })).items ?? []) as any[];
    const lengths = items.map((i) => isoSeconds(i.contentDetails.duration)).sort((a, b) => a - b);
    const pictures = (await download(items.flatMap((i) => i.snippet.thumbnails?.high?.url ?? i.snippet.thumbnails?.medium?.url ?? []))).filter((f) => f !== null);
    return pictures.length ? { titles: items.map((i) => String(i.snippet.title).slice(0, 100)), seconds: lengths[Math.floor(lengths.length / 2)] ?? 0, pictures } : null;
  }

  /** The channel behind one entry of `channelsIn`, or null when there is none. */
  async find(who: string): Promise<{ id: string; title: string; avatar: string } | null> {
    const [, kind, name] = /^(video|user):(.+)$/.exec(who) ?? [];
    const by = async (filter: Record<string, string>) => (await this.get('channels', { part: 'snippet', ...filter })).items?.[0];
    let c;
    if (kind === 'video') {
      const id = (await this.get('videos', { part: 'snippet', id: name })).items?.[0]?.snippet?.channelId;
      c = id && await by({ id });
    } else if (kind === 'user') c = await by({ forUsername: name }) ?? await by({ forHandle: `@${name}` });
    else c = await by(who.startsWith('@') ? { forHandle: who } : { id: who });
    return c ? { id: c.id, title: String(c.snippet.title), avatar: c.snippet.thumbnails?.default?.url ?? '' } : null;
  }

  /** What a channel is like, from its last 50 videos. The ones people watched most say most about it. For learning a style, never for copying content. */
  async feel(id: string): Promise<Feel | null> {
    const list = (await this.get('channels', { part: 'contentDetails', id })).items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
    if (!list) return null;
    let ids: string[];
    try { ids = ((await this.get('playlistItems', { part: 'contentDetails', playlistId: list, maxResults: '50' })).items ?? []).map((i: any) => i.contentDetails.videoId as string); } catch (e) {
      if (e instanceof YouTubeError && e.status === 404) return null; // A channel without videos has no such list.
      throw e;
    }
    if (!ids.length) return null;
    const all = ((await this.get('videos', { part: 'snippet,contentDetails,statistics', id: ids.join(',') })).items ?? []) as any[];
    // A stream that has not happened yet has no length.
    const lengths = all.map((v) => isoSeconds(v.contentDetails?.duration ?? '')).filter(Boolean);
    const best = [...all].sort((a, b) => Number(b.statistics?.viewCount ?? 0) - Number(a.statistics?.viewCount ?? 0)).slice(0, 12);
    const previews = best.flatMap((v): string[] => { const t = v.snippet.thumbnails; const url = t?.high?.url ?? t?.medium?.url; return url ? [url] : []; });
    if (!previews.length) return null;
    // YouTube keeps three pictures from inside every video next to its preview picture.
    const rows = previews.slice(0, 6).filter((u) => /\/hqdefault\.jpg$/.test(u)).map((u) => [u, ...[1, 2, 3].map((n) => u.replace(/hqdefault\.jpg$/, `hq${n}.jpg`))]);
    const files = await download([...previews, ...rows.flatMap((r) => r.slice(1))]);
    const have = (f: string | null): f is string => f !== null;
    const whole = rows.map((r, i) => [files[previews.indexOf(r[0])], ...files.slice(previews.length + i * 3, previews.length + i * 3 + 3)]).filter((r): r is string[] => r.every(have));
    const inside = whole.length >= 3;
    const pictures = inside ? whole.flat() : files.slice(0, previews.length).filter(have);
    return { length: usualLength(lengths), titles: best.map((v) => String(v.snippet.title).slice(0, 100)), pictures, inside };
  }

  /** Takes a video off YouTube. There is no way back, so this is only ever called for the owner's own click. */
  async deleteVideo(id: string): Promise<void> {
    const r = await this.send(`${this.at.api}/videos?${new URLSearchParams({ id })}`, { method: 'DELETE' });
    if (r.status === 404) return; // Gone already.
    if (!r.ok) await this.fail(r);
  }

  async niche(query: string, region: string): Promise<TrendItem[]> {
    const found = await this.get('search', { part: 'id', type: 'video', q: query, order: 'viewCount', maxResults: '25', regionCode: region, publishedAfter: new Date(Date.now() - 45 * 86_400_000).toISOString() });
    const ids = (found.items ?? []).map((i: any) => i.id.videoId).filter(Boolean);
    if (!ids.length) return [];
    const r = await this.get('videos', { part: 'snippet,statistics,contentDetails', id: ids.join(',') });
    return (r.items ?? []).map((v: any) => ({
      title: v.snippet.title, channel: v.snippet.channelTitle, views: Number(v.statistics.viewCount ?? 0), publishedAt: v.snippet.publishedAt.slice(0, 10), seconds: isoSeconds(v.contentDetails.duration),
    }));
  }
}

function readComment(c: any, videoId: string, parent: string | null): Comment {
  const s = c.snippet;
  return { id: c.id, videoId, author: String(s.authorDisplayName ?? ''), authorId: String(s.authorChannelId?.value ?? ''), text: String(s.textDisplay ?? ''), at: Date.parse(s.publishedAt), updated: String(s.updatedAt ?? s.publishedAt), parent };
}

/** A refused report means the numbers do not exist for this channel. Anything else is a real problem. */
function ignoreRefusal(e: unknown): undefined {
  if (e instanceof YouTubeError && (e.status === 400 || e.status === 403) && !e.temporary) return undefined;
  throw e;
}
