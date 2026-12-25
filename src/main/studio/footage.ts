import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import type { Order, Video } from '../../shared/types';
import { slug } from '../keep';
import { run, type RunResult } from '../proc';
import { withEncoder } from './hardware';
import { probe, type MediaTools } from './media';

/**
 * Real footage from the internet, downloaded with yt-dlp.
 * A video that goes on a channel must not cost the owner a copyright strike. So Claude cannot download just anything:
 * Hydrogen reads the licence itself, takes short pieces without their sound, and writes the credits into the description.
 * The one exception is a video that the owner linked in the order for a single video. That is the owner's own choice.
 */
export interface FootageJob { ytdlp: string; /** What the owner linked to in the order. */ links: string[] }

/** One downloaded piece. Kept next to the video, for the credits. */
export interface Clip { file: string; title: string; author: string; license: string; url: string; seconds: number; /** Linked by the owner, so nobody checked the licence. */ owner?: boolean }
export interface Found { url: string; title: string; author: string; seconds: number; license: string; size: string }

export interface Reach {
  ytdlp: (args: string[], cwd?: string) => Promise<RunResult>;
  json: (url: string) => Promise<any>;
}

/** YouTube does not pay for videos that are mostly other people's footage, so there is a limit for each piece and for all of them. */
const MOST = { piece: 15, pieces: 8, share: 1 / 3 };
/** A video that the owner linked. */
const MOST_LINKED = 30 * 60;
/** Up to here it is quicker to download the whole video than to have a piece cut out of it on the way. */
const SMALL = 180;
const BYTES = '1500M';
const COMMONS = 'https://commons.wikimedia.org/w/api.php';
/** On YouTube, these are nearly always somebody else's work, whatever the uploader says about the licence. */
const RISKY = ['music', 'gaming', 'movies', 'shows', 'trailers', 'sports'];

/**
 * The licence in short, if the footage may be cut, used on a channel that earns money, and published under YouTube's own terms.
 * That leaves the public domain, CC0 and CC BY. NonCommercial, NoDerivatives and ShareAlike do not fit, and neither does anything unclear.
 */
export function freeLicense(said: unknown): string | null {
  const t = String(said ?? '').trim().toLowerCase().replace(/^https?:\/\/(?:www\.)?/, '').replace(/[\s_-]+/g, ' ').replace(/[/.]+$/, '');
  if (/^(?:cc0(?: 1\.0)?(?: universal)?|creative commons zero, public domain dedication|creativecommons\.org\/publicdomain\/zero\/1\.0(?:\/deed\.\w+)?)$/.test(t)) return 'CC0';
  if (/^(?:public domain|creativecommons\.org\/(?:licenses\/publicdomain|publicdomain\/mark\/1\.0(?:\/deed\.\w+)?))$/.test(t)) return 'Public domain';
  if (t === 'creative commons attribution license (reuse allowed)') return 'CC BY 3.0'; // How YouTube puts it.
  const by = /^(?:creative commons attribution|cc by|creativecommons\.org\/licenses\/by\/)\s?(\d\.\d)?(?: (?:international|unported|generic|[a-z]{2})|\/[a-z]{2}|\/deed\.\w+)?$/.exec(t);
  return by ? `CC BY${by[1] ? ` ${by[1]}` : ''}` : null;
}

/** The two places whose licences Hydrogen can read. Null for every other address. */
export function placeOf(url: string): 'commons' | 'youtube' | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== 'https:' || u.port || u.username) return null;
  const host = u.hostname.replace(/^(?:www|m)\./, '');
  if (host === 'commons.wikimedia.org' && u.pathname.startsWith('/wiki/File:')) return 'commons';
  if ((host === 'youtube.com' && (/^\/watch$/.test(u.pathname) && u.searchParams.has('v') || /^\/shorts\/[\w-]+$/.test(u.pathname))) || (host === 'youtu.be' && /^\/[\w-]+$/.test(u.pathname))) return 'youtube';
  return null;
}

/** Every address in what the owner wrote. Only for a single video: a channel publishes on its own, so there the licence always decides. */
export function linksOf({ order, feedback }: { order?: Order | null; feedback?: Video['feedback'] }): string[] {
  if (!order) return [];
  return [...new Set([order.about, order.use, feedback ?? ''].join('\n').match(/https?:\/\/[^\s<>"']+/gi)?.map((u) => u.replace(/[.,;:!?)\]]+$/, '')) ?? [])];
}

/** Text from strangers, on one line and not longer than it has to be. */
const plain = (s: unknown, n = 120) => String(s ?? '').replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&nbsp;/g, ' ').replace(/[<>\s\u0000-\u001f]+/g, ' ').trim().slice(0, n).trim();

export function reach(ytdlp: string, media: MediaTools): Reach {
  // YouTube needs a JavaScript engine. This process is one: Hydrogen's own program, running as Node.
  const base = ['--ignore-config', '--no-plugin-dirs', '--no-playlist', '--no-warnings', '--no-progress', '--socket-timeout', '30', '--no-js-runtimes', '--js-runtimes', `node:${process.execPath}`, ...(isAbsolute(media.ffmpeg) ? ['--ffmpeg-location', dirname(media.ffmpeg)] : [])];
  return {
    ytdlp: (args, cwd) => run(ytdlp, [...base, ...args], { cwd, timeoutMs: 20 * 60_000, maxOutput: 30_000_000 }),
    json: async (url) => {
      const r = await fetch(url, { headers: { 'user-agent': 'Hydrogen (desktop video app)' }, signal: AbortSignal.timeout(30_000) });
      if (!r.ok) throw new Error(`${new URL(url).hostname} answered ${r.status}.`);
      return r.json();
    },
  };
}

const why = (r: RunResult) => (r.timedOut ? 'It took too long.' : plain(r.stderr.split(/\r?\n/).findLast((l) => l.startsWith('ERROR:'))?.slice(6) ?? r.stderr.slice(-300), 400) || 'yt-dlp gave no reason.');

async function commons(net: Reach, query: Record<string, string>): Promise<Found[]> {
  const r = await net.json(`${COMMONS}?${new URLSearchParams({ action: 'query', format: 'json', formatversion: '2', prop: 'videoinfo', viprop: 'url|size|user|extmetadata', ...query })}`);
  return ((r.query?.pages ?? []) as any[]).sort((a, b) => (a.index ?? 0) - (b.index ?? 0)).flatMap((p) => {
    const v = p.videoinfo?.[0];
    const m = v?.extmetadata ?? {};
    const license = freeLicense(m.LicenseShortName?.value) ?? freeLicense(m.UsageTerms?.value);
    // A restriction is something beside the copyright, such as a trademark or a person's rights.
    if (!v?.duration || !license || m.Restrictions?.value) return [];
    return [{ url: String(v.descriptionurl), title: plain(m.ObjectName?.value) || plain(p.title).replace(/^File:|\.\w+$/g, ''), author: plain(m.Artist?.value) || plain(v.user) || 'unknown', seconds: Number(v.duration), license, size: `${v.width}x${v.height}` }];
  });
}

async function youtube(net: Reach, words: string): Promise<Found[]> {
  // The filter "Creative Commons" of YouTube's own search, for videos only.
  const r = await net.ytdlp(['--flat-playlist', '--playlist-items', '1:12', '--dump-single-json', '--yes-playlist', `https://www.youtube.com/results?${new URLSearchParams({ search_query: words, sp: 'EgQQATAB' })}`]);
  if (r.code !== 0) throw new Error(why(r));
  return ((JSON.parse(r.stdout).entries ?? []) as any[]).filter((e) => e?.id && e.duration).map((e) => ({ url: `https://www.youtube.com/watch?v=${e.id}`, title: plain(e.title), author: plain(e.channel ?? e.uploader) || 'unknown', seconds: Number(e.duration), license: 'CC BY 3.0', size: '' }));
}

/** Footage that is free to reuse. Wikimedia Commons comes first: people there check who really made something. */
export async function findFootage(net: Reach, words: string): Promise<{ found: Found[]; problems: string[] }> {
  const query = plain(words, 200);
  if (!query) throw new Error('Say what to look for.');
  const [a, b] = await Promise.allSettled([commons(net, { generator: 'search', gsrsearch: `${query} filetype:video`, gsrnamespace: '6', gsrlimit: '50' }), youtube(net, query)]);
  return {
    found: [...(a.status === 'fulfilled' ? a.value.slice(0, 10) : []), ...(b.status === 'fulfilled' ? b.value : [])],
    problems: [a.status === 'rejected' && `Wikimedia Commons could not be searched: ${(a.reason as Error).message}`, b.status === 'rejected' && `YouTube could not be searched: ${(b.reason as Error).message}`].filter((x): x is string => Boolean(x)),
  };
}

const store = (dir: string) => join(dir, '.hydrogen', 'footage');
export function clipsOf(dir: string): Clip[] {
  if (!existsSync(store(dir))) return [];
  return readdirSync(store(dir)).filter((f) => f.endsWith('.json')).sort().flatMap((f) => { try { return [JSON.parse(readFileSync(join(store(dir), f), 'utf8')) as Clip]; } catch { return []; } });
}

/** Reads what a video is, and says why it may not be used, or under which licence it may. */
function judge(info: any): string {
  const license = freeLicense(info.license);
  if (!license) throw new Error(`It is not free to reuse. Its licence: ${plain(info.license) || 'none given, so all rights are reserved'}. Look for something else, or animate it.`);
  if (Number(info.age_limit) >= 18) throw new Error('It is only for adults.');
  if (info.track || info.album || info.artists?.length) throw new Error('It belongs to a piece of music, which somebody would claim. Look for something else.');
  const risky = ((info.categories ?? []) as string[]).find((c) => RISKY.includes(c.toLowerCase()));
  if (risky && placeOf(info.webpage_url ?? '') === 'youtube') throw new Error(`It is filed under ${plain(risky)}, where the uploader is rarely the one who owns the pictures. Look for something else.`);
  return license;
}

export interface Wanted { url: string; from?: number; seconds?: number; insteadOf?: string }

/** Downloads a piece into the folder footage, ready to be cut. */
export async function fetchFootage(net: Reach, o: { dir: string; media: MediaTools; encoders: string[]; targetSeconds: number; links: string[] }, want: Wanted): Promise<Clip & { file: string; whole: number }> {
  const { dir, media } = o;
  const owner = o.links.includes(want.url);
  const place = placeOf(want.url);
  if (!owner && !place) throw new Error('Only addresses from find_footage work here: Wikimedia Commons and YouTube.');
  const old = want.insteadOf ? clipsOf(dir).find((c) => c.file === want.insteadOf) : undefined;
  if (want.insteadOf && !old) throw new Error(`${want.insteadOf} is not a clip from here.`);
  const others = clipsOf(dir).filter((c) => !c.owner && c.file !== old?.file);
  const left = Math.max(MOST.piece, o.targetSeconds * MOST.share) - others.reduce((n, c) => n + c.seconds, 0);
  if (!owner && (others.length >= MOST.pieces || left < 1)) throw new Error('This video has all the footage it may have. More of it, and YouTube may count the video as reused content, which it does not pay for. Take a clip that is there already, or name one in instead_of.');

  mkdirSync(store(dir), { recursive: true });
  mkdirSync(join(dir, 'footage'), { recursive: true });
  const asked = await net.ytdlp(['--dump-single-json', '--playlist-items', '1', want.url]);
  if (asked.code !== 0) throw new Error(`It could not be read: ${why(asked)}`);
  let info = JSON.parse(asked.stdout);
  // Some pages hold several videos. The first one is the one that shows.
  if (info._type === 'playlist') info = info.entries?.find(Boolean);
  if (!info) throw new Error('There is no video at this address.');
  if (info.is_live) throw new Error('It is a live stream.');
  const license = owner ? freeLicense(info.license) ?? '' : judge(info);
  // On Wikimedia Commons whoever uploads something is often not the one who made it.
  const known = place === 'commons' ? (await commons(net, { titles: decodeURIComponent(new URL(want.url).pathname.slice('/wiki/'.length)) }).catch(() => []))[0] : undefined;

  const whole = Number(info.duration) || 0;
  const from = Math.max(0, Number(want.from) || 0);
  if (whole && from >= whole) throw new Error(`It is only ${whole.toFixed(0)} seconds long.`);
  const most = owner ? MOST_LINKED : Math.min(MOST.piece, left);
  const seconds = Math.min(most, Number(want.seconds) > 0 ? Number(want.seconds) : most, whole ? whole - from : most);

  // Several specialists can be at it at once. A folder can only be made by one of them.
  const title = plain(known?.title ?? info.title) || 'Untitled';
  let name = '';
  for (let n = 1; !name; n++) {
    const next = `${slug(title) || 'clip'}${n > 1 ? `-${n}` : ''}`;
    if (existsSync(join(dir, 'footage', `${next}.mp4`))) continue;
    try { mkdirSync(join(store(dir), next)); name = next; } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
  }
  const work = join(store(dir), name);
  const file = `footage/${name}.mp4`;
  try {
    writeFileSync(join(work, 'info.json'), JSON.stringify(info));
    const download = async (piece: boolean) => {
      const r = await net.ytdlp([
        '--load-info-json', 'info.json', '--no-mtime', '--force-overwrites', '--max-filesize', BYTES, '-S', 'res:1080', '-f', owner ? 'bv*+ba/b' : 'bv*/b', '-o', 'clip.%(ext)s',
        ...(piece ? ['--download-sections', `*${from}-${from + seconds}`] : []),
      ], work);
      const got = readdirSync(work).find((f) => /^clip\.\w+$/.test(f) && !f.endsWith('.part'));
      return { got, problem: got ? '' : r.code ? why(r) : 'It is too large.' };
    };
    const piece = !whole || (whole > SMALL && whole > seconds);
    let start = piece ? 0 : from;
    let r = await download(piece);
    if (!r.got && piece && whole && whole <= MOST_LINKED) { start = from; r = await download(false); }
    if (!r.got) throw new Error(`It could not be downloaded: ${r.problem}`);
    // Always the same kind of file, which every program here can read.
    const args = ['-y', '-v', 'error', '-ss', String(start), '-i', join(work, r.got), '-t', String(seconds), '-map', '0:v:0', ...(owner ? ['-map', '0:a:0?', '-c:a', 'aac'] : ['-an']),
      '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-c:v', 'auto', '-map_metadata', '-1', join(dir, file)];
    let problem = '';
    let made = false;
    for (const variant of withEncoder(args, o.encoders)) {
      const x = await run(media.ffmpeg, variant, { timeoutMs: 60 * 60_000 });
      if (x.code === 0) { made = true; break; }
      problem ||= x.stderr.slice(-300);
    }
    const p = made ? await probe(media, join(dir, file)).catch(() => null) : null;
    if (!p?.video || !p.seconds) { rmSync(join(dir, file), { force: true }); throw new Error(`The download could not be read. ${problem}`.trim()); }
    const clip: Clip = { file, title, author: known?.author ?? (plain(info.channel ?? info.uploader ?? info.creator) || 'unknown'), license, url: plain(info.webpage_url ?? want.url, 500), seconds: Math.round(p.seconds * 10) / 10, ...(owner ? { owner } : {}) };
    writeFileSync(join(store(dir), `${name}.json`), JSON.stringify(clip));
    if (old) { rmSync(join(dir, old.file), { force: true }); rmSync(join(store(dir), old.file.replace(/^footage\/(.*)\.mp4$/, '$1.json')), { force: true }); }
    return { ...clip, whole };
  } finally { rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
}

const LINK: [RegExp, (version: string) => string][] = [[/^CC BY ?(.*)$/, (v) => ` (https://creativecommons.org/licenses/by/${v || '4.0'}/)`], [/^CC0$/, () => ' (https://creativecommons.org/publicdomain/zero/1.0/)']];
const creditOf = (c: Clip) => { const l = LINK.find(([r]) => r.test(c.license)); return `"${c.title}" by ${c.author}, ${c.license}${l ? l[1](l[0].exec(c.license)![1] ?? '') : ''}: ${c.url}`; };
const HEAD = 'Footage, shortened and edited:';
/** YouTube takes 5000 bytes. */
const ROOM = 4850;

/** The description with a line for everyone whose footage may be in the video, as their licences ask for. Lines that are there already stay as they are. */
export function withCredits(description: string, dir: string): string {
  const lines = clipsOf(dir).filter((c) => !c.owner).filter((c, i, all) => all.findIndex((x) => x.url === c.url) === i).filter((c) => !description.includes(c.url)).map(creditOf);
  if (!lines.length) return description;
  const credits = `${description.includes(HEAD) ? '' : `${HEAD}\n`}${lines.join('\n')}`;
  let text = description.trim();
  while (text && Buffer.byteLength(`${text}\n\n${credits}`) > ROOM) text = [...text].slice(0, -20).join('').trimEnd();
  return `${text}${description.includes(HEAD) ? '\n' : '\n\n'}${credits}`.trim();
}
