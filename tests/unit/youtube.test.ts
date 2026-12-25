import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanDetails, isoSeconds, parseClient, ReconnectError, YouTube, YouTubeError, type Tokens, type UploadRequest } from '../../src/main/youtube';
import { startGoogle } from '../mocks/google.mjs';

let g: Awaited<ReturnType<typeof startGoogle>>;
let tokens: Tokens | null;
let yt: YouTube;
const signal = () => new AbortController().signal;
const file = join(mkdtempSync(join(tmpdir(), 'hydrogen-yt-')), 'v.mp4');
writeFileSync(file, Buffer.alloc(40 * 1024 * 1024, 7));
const details = { title: 'A <b> title', description: 'Words', tags: ['one', 'two words'], categoryId: '27', realisticSyntheticContent: false };

beforeEach(async () => {
  g = await startGoogle();
  tokens = { access: 'a', refresh: 'r', expires: Date.now() + 3_600_000 };
  yt = new YouTube({ client: () => ({ id: 'id', secret: 's' }), tokens: () => tokens, save: (t) => { tokens = t; } }, g.endpoints);
});
afterEach(() => g.close());

const upload = (o: Partial<UploadRequest> = {}) => yt.upload({
  file, details, madeForKids: false, language: 'en', publishAt: null, uploadUrl: null, onUploadUrl: () => {}, onProgress: () => {}, signal: signal(), ...o,
});

describe('signing in', () => {
  it('connects through the browser and keeps the sign-in', async () => {
    tokens = null;
    await yt.connect((u) => { void fetch(u); }, signal());
    expect(tokens).toMatchObject({ access: 'first', refresh: 'r1' });
  });
  it('explains when a permission was left unticked', async () => {
    g.state.scopes = 'https://www.googleapis.com/auth/youtube.upload';
    await expect(yt.connect((u) => { void fetch(u); }, signal())).rejects.toThrow('tick every box');
  });
  it('ignores a reply that did not come from this sign-in', async () => {
    const stop = new AbortController();
    const p = yt.connect((u) => {
      const back = new URL(u).searchParams.get('redirect_uri');
      void fetch(`${back}/?code=stolen&state=wrong`).then((r) => { expect(r.status).toBe(404); stop.abort(); });
    }, stop.signal);
    await expect(p).rejects.toThrow('cancelled');
  });
  it('renews an old sign-in once, even for parallel requests', async () => {
    tokens!.expires = Date.now();
    await Promise.all([yt.channel(), yt.channel(), yt.channel()]);
    expect(g.state.refreshes).toBe(1);
  });
  it('asks to reconnect when Google withdrew access', async () => {
    tokens!.expires = 0; g.state.revoked = true;
    await expect(yt.channel()).rejects.toBeInstanceOf(ReconnectError);
  });
  it('reads only a desktop client file', () => {
    expect(parseClient('{"installed":{"client_id":"a","client_secret":"b"}}')).toEqual({ id: 'a', secret: 'b' });
    expect(parseClient('{"web":{"client_id":"a","client_secret":"b"}}')).toBeNull();
    expect(parseClient('nope')).toBeNull();
  });
});

describe('uploading', () => {
  it('sends the whole file and the right settings', async () => {
    const when = Date.now() + 86_400_000;
    expect(await upload({ publishAt: when })).toBe('vid1');
    const v = g.state.videos.get('vid1');
    expect(g.state.uploads[0].got).toBe(40 * 1024 * 1024);
    expect(v.snippet.title).toBe('A b title');
    expect(v.status).toMatchObject({ privacyStatus: 'private', publishAt: new Date(when).toISOString(), selfDeclaredMadeForKids: false, containsSyntheticMedia: false });
  });
  it('is public at once when no time is given', async () => {
    await upload();
    expect(g.state.videos.get('vid1').status).toMatchObject({ privacyStatus: 'public' });
    expect(g.state.videos.get('vid1').status.publishAt).toBeUndefined();
  });
  it('carries on after server errors', async () => {
    g.state.failChunks = 2;
    expect(await upload()).toBe('vid1');
  });
  it('does not post twice when the answer to the last piece is lost', async () => {
    g.state.dropAfterLastChunk = true;
    expect(await upload()).toBe('vid1');
    expect(g.state.uploads).toHaveLength(1);
    expect(g.state.videos.size).toBe(1);
  });
  it('continues an upload from before a restart', async () => {
    let url = '';
    const stop = new AbortController();
    await expect(upload({ onUploadUrl: (u) => { url = u; }, onProgress: () => stop.abort(), signal: stop.signal })).rejects.toThrow();
    expect(await upload({ uploadUrl: url })).toBe('vid1');
    expect(await upload({ uploadUrl: url })).toBe('vid1');
    expect(g.state.uploads).toHaveLength(1);
  });
  it('treats a daily upload limit as temporary', async () => {
    g.state.quota = true;
    const e = await upload().catch((x) => x);
    expect(e).toBeInstanceOf(YouTubeError);
    expect(e.temporary).toBe(true);
  });
});

describe('data', () => {
  it('leaves out revenue when the channel is not monetized', async () => {
    await upload();
    const m = (await yt.videoMetrics(['vid1'], Date.now() - 1e9)).get('vid1')!;
    expect(m).toMatchObject({ views: 1000, averageViewPercentage: 47.5, clickRate: 5.1 });
    expect(m.revenue).toBeUndefined();
    expect((await yt.channelDays(28))[0].revenue).toBeNull();
    g.state.monetized = true;
    expect((await yt.channelDays(28))[0].revenue).toBe(1.5);
  });
  it('sees an account without a channel', async () => { g.state.channel = null as never; expect(await yt.channel()).toBeNull(); });
  it('asks again at once when a connection has run out, but only when it reads', async () => {
    g.state.cutOff = 1;
    expect((await yt.channel())?.id).toBeTruthy();
    g.state.cutOff = 2;
    await expect(yt.channel()).rejects.toThrow('could not be reached');
    g.state.cutOff = 1;
    await expect(yt.moderate(['c1'], 'heldForReview')).rejects.toThrow('could not be reached');
    expect(g.state.moderated).toEqual([]);
  });
  it('keeps the settings it does not change', async () => {
    await yt.updateChannel('UC1', { description: 'New', keywords: ['a b', 'c'], language: 'en' });
    expect(g.state.branding.brandingSettings.channel).toMatchObject({ country: 'US', description: 'New', keywords: '"a b" c' });
  });
  it('reads durations', () => { expect(isoSeconds('PT1H2M3S')).toBe(3723); expect(isoSeconds('PT45S')).toBe(45); });
});

describe('fitting YouTube\'s limits', () => {
  it('shortens titles, descriptions and tags', () => {
    const d = cleanDetails({ ...details, title: 'x'.repeat(150), description: 'é'.repeat(5000), tags: Array.from({ length: 80 }, (_, i) => `tag number ${i}`) });
    expect([...d.title]).toHaveLength(100);
    expect(Buffer.byteLength(d.description)).toBeLessThanOrEqual(5000);
    expect(d.tags.reduce((n, t) => n + t.length + 3, 0)).toBeLessThanOrEqual(500);
  });
});
