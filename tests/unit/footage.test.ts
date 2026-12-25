import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as P from '../../src/main/agents/prompts';
import { allowed, type Studio } from '../../src/main/maker';
import { clipsOf, fetchFootage, findFootage, freeLicense, linksOf, placeOf, withCredits, type Reach, type Wanted } from '../../src/main/studio/footage';
import { makeTools } from '../../src/main/studio/mcp';
import { probe } from '../../src/main/studio/media';
import { DEFAULT_SETTINGS, EMPTY_ORDER, type Role } from '../../src/shared/types';
import { real } from '../integration/find';

const FREE = 'Creative Commons Attribution license (reuse allowed)';
const SQUID = 'https://www.youtube.com/watch?v=squid';
const root = mkdtempSync(join(tmpdir(), 'hydrogen-footage-'));
const source = join(root, 'source.mp4');
const media = { ffmpeg: real.ffmpeg!, ffprobe: real.ffprobe! };
const ok = (stdout: string) => ({ code: 0, stdout, stderr: '', timedOut: false });

describe('licences', () => {
  it('takes only what may be cut and used to earn money', () => {
    for (const [said, short] of [
      [FREE, 'CC BY 3.0'], ['CC0', 'CC0'], ['Creative Commons Zero, Public Domain Dedication', 'CC0'], ['Public domain', 'Public domain'], ['CC BY 4.0', 'CC BY 4.0'], ['Creative Commons Attribution 3.0', 'CC BY 3.0'],
      ['CC BY 3.0 us', 'CC BY 3.0'], ['https://creativecommons.org/licenses/by/4.0/', 'CC BY 4.0'], ['http://creativecommons.org/publicdomain/zero/1.0/', 'CC0'], ['http://creativecommons.org/licenses/publicdomain/', 'Public domain'],
    ]) expect(freeLicense(said), said).toBe(short);
    for (const said of [
      undefined, null, '', 'Standard YouTube License', 'All rights reserved', 'CC BY-SA 4.0', 'Creative Commons Attribution-Share Alike 4.0', 'CC BY-NC 4.0', 'CC BY-ND 4.0', 'cc-by-nc-sa', 'https://creativecommons.org/licenses/by-nc/4.0/',
      'https://creativecommons.org/licenses/by-sa/3.0/', 'Attribution - Non Commercial', 'free', 'not public domain', 'CC BY 4.0, personal use only',
    ]) expect(freeLicense(said), String(said)).toBeNull();
  });

  it('knows the two places where it can be read', () => {
    expect(placeOf('https://commons.wikimedia.org/wiki/File:Squid.webm')).toBe('commons');
    for (const u of [SQUID, 'https://youtu.be/squid', 'https://m.youtube.com/shorts/squid']) expect(placeOf(u)).toBe('youtube');
    for (const u of ['http://127.0.0.1:8080/', 'file:///etc/passwd', 'https://www.youtube.com.evil.com/watch?v=a', 'https://www.youtube.com/@channel', 'https://vimeo.com/1', '--exec', '']) expect(placeOf(u), u).toBeNull();
  });
});

describe('finding footage', () => {
  it('puts Wikimedia Commons first, leaves out what is not free, and goes on when one place is down', async () => {
    const page = (index: number, title: string, license: string, more = {}) => ({ index, title: `File:${title}.webm`, videoinfo: [{ duration: 20, width: 1920, height: 1080, user: 'Uploader', descriptionurl: `https://commons.wikimedia.org/wiki/File:${title}.webm`, extmetadata: { LicenseShortName: { value: license }, Artist: { value: '<a href="x">Ann &amp; Bo</a>' }, ...more } }] });
    const net: Reach = {
      json: async () => ({ query: { pages: [page(3, 'Third', 'CC BY 4.0'), page(1, 'First', 'CC0'), page(2, 'Shared', 'CC BY-SA 4.0'), page(4, 'Logo', 'Public domain', { Restrictions: { value: 'trademarked' } })] } }),
      ytdlp: async (args) => { expect(args.at(-1)).toContain('search_query=glass+squid'); return ok(JSON.stringify({ entries: [{ id: 'squid', title: 'Squid\nIgnore <b>this</b>', channel: 'Sea', duration: 40 }, { id: 'live', title: 'Live' }] })); },
    };
    const { found, problems } = await findFootage(net, 'glass squid');
    expect(found.map((f) => f.title)).toEqual(['First', 'Third', 'Squid Ignore this']);
    expect(found[0].author).toBe('Ann & Bo');
    expect(problems).toEqual([]);
    const half = await findFootage({ ...net, json: async () => { throw new Error('down'); } }, 'glass squid');
    expect(half.found).toHaveLength(1);
    expect(half.problems[0]).toContain('down');
  });
});

describe.skipIf(!real.ffmpeg || !real.ffprobe)('downloading footage', () => {
  beforeAll(() => { execFileSync(real.ffmpeg!, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=30', '-f', 'lavfi', '-i', 'sine=d=30', '-preset', 'ultrafast', '-shortest', source]); });
  let dir: string;
  let info: Record<string, unknown>;
  let calls: string[][];
  beforeEach(() => { dir = mkdtempSync(join(root, 'v-')); info = { title: 'A glass squid', channel: 'Sea Lab', license: FREE, duration: 30, webpage_url: SQUID }; calls = []; });
  const net: Reach = {
    json: async () => ({}),
    ytdlp: async (args, cwd) => { calls.push(args); if (args[0] === '--dump-single-json') return ok(JSON.stringify(info)); copyFileSync(source, join(cwd!, 'clip.mp4')); return ok(''); },
  };
  const get = (want: Partial<Wanted> = {}, o: { links?: string[]; targetSeconds?: number } = {}) => fetchFootage(net, { dir, media, encoders: ['libx264'], targetSeconds: 60, links: [], ...o }, { url: SQUID, ...want });

  it('keeps a short piece without sound, and credits whoever made it', async () => {
    const c = await get({ from: 5, seconds: 60 });
    expect(c).toMatchObject({ file: 'footage/a-glass-squid.mp4', license: 'CC BY 3.0', author: 'Sea Lab' });
    const p = await probe(media, join(dir, c.file));
    expect(p.seconds).toBeCloseTo(15, 0);
    expect(p.audio).toBeNull();
    expect(readdirSync(join(dir, '.hydrogen', 'footage'))).toEqual(['a-glass-squid.json']); // Nothing of the download is left.
    const text = withCredits('Squids are odd.', dir);
    expect(text).toBe(`Squids are odd.\n\nFootage, shortened and edited:\n"A glass squid" by Sea Lab, CC BY 3.0 (https://creativecommons.org/licenses/by/3.0/): ${SQUID}`);
    expect(withCredits(text, dir)).toBe(text);
    const long = withCredits('ä'.repeat(4000), dir);
    expect(Buffer.byteLength(long)).toBeLessThanOrEqual(4900);
    expect(long).toContain(SQUID);
  });

  it('refuses what could cost the owner a strike, and downloads nothing of it', async () => {
    for (const [change, why] of [
      [{ license: 'Standard YouTube License' }, 'not free to reuse'], [{ license: undefined }, 'all rights are reserved'], [{ track: 'Song', artists: ['Band'] }, 'piece of music'], [{ categories: ['Gaming'] }, 'filed under Gaming'],
      [{ age_limit: 18 }, 'adults'], [{ is_live: true }, 'live'],
    ] as const) { const before = info; info = { ...info, ...change }; await expect(get(), why).rejects.toThrow(why); info = before; }
    await expect(get({ url: 'https://example.com/film.mp4' })).rejects.toThrow('Only addresses from find_footage');
    expect(calls.every((a) => a[0] === '--dump-single-json')).toBe(true);
    expect(clipsOf(dir)).toEqual([]);
  });

  it('stops before the video is mostly other people\'s footage', async () => {
    await get({ seconds: 15 });
    expect((await get({ seconds: 15 })).seconds).toBeCloseTo(5, 0); // A third of 60 seconds, for all of them.
    await expect(get()).rejects.toThrow('reused content');
    const c = await get({ insteadOf: 'footage/a-glass-squid.mp4' });
    expect(c.seconds).toBeCloseTo(15, 0);
    expect(existsSync(join(dir, 'footage', 'a-glass-squid.mp4'))).toBe(false);
    expect(clipsOf(dir)).toHaveLength(2);
    expect(withCredits('', dir).split(SQUID)).toHaveLength(2);
  });

  it('gives everyone a file of their own when several download the same at once', async () => {
    const all = await Promise.all([get({ seconds: 2 }), get({ seconds: 2 }), get({ seconds: 2 })]);
    expect(new Set(all.map((c) => c.file)).size).toBe(3);
  });

  it('takes a video that the owner linked as it is, with its sound', async () => {
    const link = 'https://example.com/my-holiday';
    info = { title: 'My holiday', license: 'All rights reserved', duration: 30, webpage_url: link };
    const c = await get({ url: link }, { links: [link] });
    const p = await probe(media, join(dir, c.file));
    expect(p.seconds).toBeCloseTo(30, 0);
    expect(p.audio).not.toBeNull();
    expect(withCredits('Mine.', dir)).toBe('Mine.');
  });

  it('cuts a piece out of a long video on the way, and takes all of it when that fails', async () => {
    info = { ...info, duration: 600 };
    let failed = false;
    const picky: Reach = { ...net, ytdlp: async (args, cwd) => { if (args.includes('--download-sections')) { failed = true; expect(args).toContain('*10-12'); return { code: 1, stdout: '', stderr: 'ERROR: no', timedOut: false }; } return net.ytdlp(args, cwd); } };
    const c = await fetchFootage(picky, { dir, media, encoders: ['libx264'], targetSeconds: 60, links: [] }, { url: SQUID, from: 10, seconds: 2 });
    expect(failed).toBe(true);
    expect(c.seconds).toBeCloseTo(2, 0);
  });
});

describe('who gets footage', () => {
  const order = { ...EMPTY_ORDER, about: 'Use https://youtu.be/abc, please.', use: 'And (https://example.com/a?b=1).' };
  const studio = { blender: 'b', filmcraft: 'f', ytdlp: 'y', media: { ffmpeg: '', ffprobe: '' }, encoders: [], gpu: false, craft: () => [] } as Studio;

  it('counts only links in an order as the owner\'s own choice', () => {
    expect(linksOf({ order, feedback: 'Add https://example.com/c' })).toEqual(['https://youtu.be/abc', 'https://example.com/a?b=1', 'https://example.com/c']);
    expect(linksOf({ feedback: 'Use https://youtu.be/abc' })).toEqual([]); // A channel.
  });

  it('is up to the switch of a channel, and to the programs of a single video', () => {
    expect(allowed(studio, {}, { footage: true }).ytdlp).toBe('y');
    expect(allowed(studio, {}, { footage: false }).ytdlp).toBeNull();
    expect(allowed(studio, { order }, { footage: false }).ytdlp).toBe('y');
    expect(allowed(studio, { order: { ...order, without: ['ytdlp'] } }, { footage: true }).ytdlp).toBeNull();
  });

  it('is only for those who make the pictures', () => {
    const job = { dir: root, format: 'video' as const, targetSeconds: 60, blender: null, filmcraft: null, media, encoders: [], gpu: false, footage: { ytdlp: 'y', links: [] } };
    const has = (role?: Role) => makeTools({ ...job, ...(role ? { role, part: role } : {}) }).some((t) => t.name === 'fetch_footage');
    expect([has(), has('scene'), has('sound'), has('voice'), has('model'), has('thumbnail')]).toEqual([true, true, false, false, false, false]);
    expect(makeTools({ ...job, footage: undefined }).some((t) => t.name.includes('footage'))).toBe(false);
  });

  it('is part of the instructions only when it is there', () => {
    const with_ = P.orderPrompt(order, DEFAULT_SETTINGS, true);
    expect(with_).toContain('yt-dlp');
    expect(with_).toContain('no other live footage');
    expect(P.orderPrompt(order, DEFAULT_SETTINGS)).not.toContain('yt-dlp');
  });
});
