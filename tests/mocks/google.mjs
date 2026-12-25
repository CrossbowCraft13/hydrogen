// A stand-in for Google's sign-in, YouTube and YouTube Analytics.
import { createServer } from 'node:http';

const PICTURE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAUElEQVR42u3PQQkAAAgEsAthHPtHMYcRfAuDFViq57UICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICFwWdGZhHgPapSIAAAAASUVORK5CYII=', 'base64');

export function startGoogle(port = 0) {
  const s = {
    channel: { id: 'UC1', title: 'My Channel', description: 'Old words' }, uploads: [], videos: new Map(), thumbnails: [], banners: 0, branding: null,
    refreshes: 0, revoked: false, scopes: null, failChunks: 0, monetized: false, views: () => 1000, dropAfterLastChunk: false, quota: false, now: () => Date.now(),
    /** With `multi`, each sign-in stays with the channel that was chosen for it. */
    /** Other people's channels, by handle, for nudges that name one. */
    known: new Map(), deleted: [], /** YouTube has no pictures from inside the videos. */ noFrames: false,
    /** Comments of viewers, newest first: {id, videoId, author, authorId, text, at, updated, status, replies: []}. */
    comments: [], moderated: [], commentsOff: false, refuse: new Set(), reads: 0,
    multi: false, signedIn: new Map(), others: [], revokes: 0, /** So many requests are cut off without an answer. */ cutOff: 0,
  };
  const server = createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    if (s.cutOff > 0) { s.cutOff--; req.socket.destroy(); return; }
    const chunks = [];
    try { for await (const c of req) chunks.push(c); } catch { return; } // Whoever asked was stopped in the middle of it. There is nobody to answer.
    const body = Buffer.concat(chunks);
    const json = (o, code = 200) => { res.statusCode = code; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
    const error = (code, reason, message = reason) => json({ error: { code, message, errors: [{ reason }] } }, code);
    const p = u.pathname;
    if (p === '/auth') { res.statusCode = 302; res.setHeader('location', `${u.searchParams.get('redirect_uri')}/?code=good&state=${u.searchParams.get('state')}`); s.scopes ??= u.searchParams.get('scope'); res.end(); return; }
    if (p === '/token') {
      const f = new URLSearchParams(body.toString());
      if (s.revoked) return json({ error: 'invalid_grant' }, 400);
      if (f.get('grant_type') === 'refresh_token') { s.refreshes++; if (s.multi) s.signedIn.set(`fresh${s.refreshes}`, s.signedIn.get(f.get('refresh_token'))); return json({ access_token: `fresh${s.refreshes}`, expires_in: 3600 }); }
      if (!f.get('code_verifier')) return json({ error: 'invalid_request' }, 400);
      if (s.multi) {
        const n = s.signedIn.size;
        s.signedIn.set(`access${n}`, s.channel); s.signedIn.set(`refresh${n}`, s.channel);
        return json({ access_token: `access${n}`, refresh_token: `refresh${n}`, expires_in: 3600, scope: s.scopes });
      }
      return json({ access_token: 'first', refresh_token: 'r1', expires_in: 3600, scope: s.scopes });
    }
    if (p.startsWith('/vi/') && s.noFrames && /hq\d/.test(p)) { res.statusCode = 404; res.end(PICTURE); return; }
    if (p === '/picture.png' || p.startsWith('/vi/')) { res.setHeader('content-type', 'image/png'); res.end(PICTURE); return; }
    if (p === '/revoke') s.revokes++;
    if (p === '/revoke') return json({});
    if (!req.headers.authorization?.startsWith('Bearer ')) return error(401, 'authError');
    if (p === '/api/channels' && req.method === 'PUT') { s.branding = JSON.parse(body); s.channel.description = s.branding.brandingSettings.channel.description; return json({}); }
    if (p === '/api/channels' && (u.searchParams.has('forHandle') || s.known.has(u.searchParams.get('id')))) {
      const who = u.searchParams.get('forHandle') ?? u.searchParams.get('id');
      return json({ items: s.known.has(who) ? [{ id: who, snippet: { title: who.replace('@', ''), thumbnails: {} }, contentDetails: { relatedPlaylists: { uploads: `known:${who}` } } }] : [] });
    }
    const mine = s.signedIn.get(req.headers.authorization.slice(7)) ?? s.channel;
    if (p === '/api/channels') return json({ items: mine ? [{ id: mine.id, contentDetails: { relatedPlaylists: { uploads: `UU${mine.id}` } }, snippet: { title: mine.title, description: mine.description, thumbnails: {} }, statistics: { subscriberCount: '12', viewCount: '3400', videoCount: String(s.videos.size) }, brandingSettings: { channel: { title: mine.title, country: 'US' } } }] : [] });
    if (p === '/upload/channelBanners/insert') { s.banners++; return json({ url: 'x' }); }
    if (p === '/upload/videos') {
      if (s.quota) return error(403, 'uploadLimitExceeded', 'The user has exceeded the number of videos they may upload.');
      const id = `up${s.uploads.length + 1}`;
      s.uploads.push({ id, meta: JSON.parse(body), size: Number(req.headers['x-upload-content-length']), got: 0, videoId: null });
      res.setHeader('location', `http://127.0.0.1:${server.address().port}/session/${id}`); res.end(); return;
    }
    if (p.startsWith('/session/')) {
      const up = s.uploads.find((x) => x.id === p.slice(9));
      if (!up) { res.statusCode = 404; res.end(); return; }
      const m = /bytes (\d+)-(\d+)\/(\d+)/.exec(req.headers['content-range'] ?? '');
      if (m) {
        if (s.failChunks > 0) { s.failChunks--; res.statusCode = 503; res.end(); return; }
        if (Number(m[1]) !== up.got || body.length !== Number(m[2]) - Number(m[1]) + 1) return error(400, 'badRange');
        up.got = Number(m[2]) + 1;
        if (up.got === up.size) {
          up.videoId = `vid${s.videos.size + 1}`;
          s.videos.set(up.videoId, { ...up.meta, publishedAt: s.now() });
          if (s.dropAfterLastChunk) { s.dropAfterLastChunk = false; req.socket.destroy(); return; }
        }
      }
      if (up.videoId) return json({ id: up.videoId });
      res.statusCode = 308; if (up.got) res.setHeader('range', `bytes=0-${up.got - 1}`); res.end(); return;
    }
    if (p === '/upload/thumbnails/set') { s.thumbnails.push(u.searchParams.get('videoId')); return json({}); }
    if (p === '/api/playlistItems' && u.searchParams.get('playlistId').startsWith('known:')) return json({ items: s.known.get(u.searchParams.get('playlistId').slice(6)).map((_, i) => ({ contentDetails: { videoId: `known${i}` } })) });
    if (p === '/api/playlistItems') {
      const all = [...s.videos.keys(), ...s.others.map((o) => o.id)];
      const from = Number(u.searchParams.get('pageToken') ?? 0), max = Number(u.searchParams.get('maxResults'));
      return json({ items: all.slice(from, from + max).map((videoId) => ({ contentDetails: { videoId } })), ...(from + max < all.length ? { nextPageToken: String(from + max) } : {}) });
    }
    if (p === '/api/videos' && req.method === 'DELETE') {
      const id = u.searchParams.get('id');
      const there = s.videos.delete(id) || s.others.some((o) => o.id === id);
      s.others = s.others.filter((o) => o.id !== id);
      if (!there) return error(404, 'videoNotFound');
      s.deleted.push(id);
      res.statusCode = 204; res.end(); return;
    }
    if (p === '/api/videos' && u.searchParams.get('id').startsWith('known')) return json({ items: u.searchParams.get('id').split(',').map((id, i) => ({ id, snippet: { title: [...s.known.values()][0][i], channelId: [...s.known.keys()][0], thumbnails: { high: { url: `http://127.0.0.1:${server.address().port}/vi/${id}/hqdefault.jpg` } } }, statistics: { viewCount: String(1000 + i) }, contentDetails: { duration: `PT${30 + i}S` } })) });
    if (p === '/api/videos') {
      const items = u.searchParams.get('id').split(',').filter((id) => s.videos.has(id) || s.others.some((o) => o.id === id) || id.startsWith('trend')).map((id) => {
        const other = s.others.find((o) => o.id === id);
        if (other) return { id, status: { privacyStatus: other.privacy ?? 'public' }, statistics: { viewCount: String(other.views), likeCount: '10', commentCount: '2' }, snippet: { title: other.title, publishedAt: new Date(other.at).toISOString(), thumbnails: { high: { url: 'https://i.ytimg.com/x.jpg' } } }, contentDetails: { duration: other.duration ?? 'PT4M' } };
        const v = s.videos.get(id);
        const due = v?.status.publishAt && Date.parse(v.status.publishAt) <= s.now();
        return { id, status: { privacyStatus: due ? 'public' : v?.status.privacyStatus }, statistics: { viewCount: String(v ? s.views(id) : 250000), likeCount: '40', commentCount: '5' },
          snippet: { title: v?.snippet.title ?? `Trend ${id}`, channelTitle: 'Someone', publishedAt: '2026-12-01T00:00:00Z' }, contentDetails: { duration: 'PT8M20S' } };
      });
      return json({ items });
    }
    if (p === '/api/search') return json({ items: [{ id: { videoId: 'trend1' } }, { id: { videoId: 'trend2' } }] });
    const written = (c) => ({ id: c.id, snippet: { videoId: c.videoId, authorDisplayName: c.author, authorChannelId: { value: c.authorId ?? `UC-${c.author}` }, textDisplay: c.text, publishedAt: new Date(c.at).toISOString(), updatedAt: new Date(c.updated ?? c.at).toISOString() } });
    const open = (list) => (list ?? []).filter((c) => (c.status ?? 'published') === 'published');
    if (p === '/api/commentThreads' && u.searchParams.has('allThreadsRelatedToChannelId')) {
      if (s.commentsOff) return error(403, 'commentsDisabled');
      s.reads++;
      const from = Number(u.searchParams.get('pageToken') ?? 0), max = Number(u.searchParams.get('maxResults'));
      const all = open(s.comments).filter((c) => (c.channel ?? 'UC1') === u.searchParams.get('allThreadsRelatedToChannelId'));
      return json({ items: all.slice(from, from + max).map((c) => { const r = open(c.replies); return { id: c.id, snippet: { videoId: c.videoId, topLevelComment: written(c), totalReplyCount: r.length }, ...(r.length ? { replies: { comments: r.slice(-5).map(written) } } : {}) }; }), ...(from + max < all.length ? { nextPageToken: String(from + max) } : {}) });
    }
    if (p === '/api/comments/setModerationStatus' && req.method === 'POST') {
      if (s.quota) return error(403, 'quotaExceeded');
      const ids = u.searchParams.get('id').split(','), status = u.searchParams.get('moderationStatus');
      const all = s.comments.flatMap((c) => [c, ...(c.replies ?? [])]);
      if (ids.length > 50 || ids.some((id) => s.refuse.has(id))) return error(400, 'processingFailure');
      if (ids.some((id) => !all.some((c) => c.id === id))) return error(404, 'commentNotFound');
      for (const c of all) if (ids.includes(c.id)) c.status = status;
      s.moderated.push({ ids, status });
      res.statusCode = 204; res.end(); return;
    }
    if (p === '/api/comments') return json({ items: open(s.comments.find((c) => c.id === u.searchParams.get('parentId'))?.replies).map(written) });
    if (p === '/api/commentThreads') return json({ items: [{ snippet: { topLevelComment: { snippet: { textDisplay: 'The ending was too slow' } } } }] });
    if (p === '/analytics/reports') {
      const metrics = u.searchParams.get('metrics').split(',');
      if (metrics.includes('estimatedRevenue') && !s.monetized) return error(403, 'forbidden');
      const dim = u.searchParams.get('dimensions');
      const keys = dim === 'video' ? u.searchParams.get('filters').slice(7).split(',') : dim === 'day' ? Array.from({ length: 28 }, (_, i) => new Date(Date.now() - (27 - i) * 864e5).toISOString().slice(0, 10)) : [0.01, .2, .4, .6, .8, 1];
      const val = (m, i) => ({ views: 120 + i * 14 + (i % 5) * 22, estimatedMinutesWatched: 300 + i * 20, subscribersGained: 3 + (i % 4), subscribersLost: 1, averageViewPercentage: 47.5, averageViewDuration: 92, videoThumbnailImpressions: 9000, videoThumbnailImpressionsClickRate: 5.1, estimatedRevenue: 1.5, audienceWatchRatio: 1 - i * .12 }[m] ?? 0);
      return json({ columnHeaders: [{ name: dim }, ...metrics.map((name) => ({ name }))], rows: keys.map((k, i) => [k, ...metrics.map((m) => val(m, i))]) });
    }
    return error(404, 'notFound');
  });
  server.keepAliveTimeout = 0; // Google keeps a connection for minutes. Node would close it after 5 seconds, in which a busy test computer may not get to its next request.
  return new Promise((r) => server.listen(port, '127.0.0.1', () => {
    const base = `http://127.0.0.1:${server.address().port}`;
    r({ state: s, base, close: () => { server.close(); server.closeAllConnections(); },
      endpoints: { auth: `${base}/auth`, token: `${base}/token`, revoke: `${base}/revoke`, api: `${base}/api`, upload: `${base}/upload`, analytics: `${base}/analytics` } });
  }));
}
