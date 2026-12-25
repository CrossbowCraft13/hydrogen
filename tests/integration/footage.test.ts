import { execFileSync } from 'node:child_process';
import { createReadStream, mkdtempSync, realpathSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { fetchFootage, reach, rulesOf } from '../../src/main/studio/footage';
import { probe } from '../../src/main/studio/media';
import { DEFAULT_SETTINGS } from '../../src/shared/types';
import { real } from './find';

/** The real yt-dlp, with exactly what Hydrogen tells it. The website is a stand-in. */
it.skipIf(!real.ytdlp || !real.ffmpeg || !real.ffprobe)('yt-dlp downloads all of a short video, and a piece of a long one', async () => {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'hydrogen-ytdlp-'));
  const media = { ffmpeg: real.ffmpeg!, ffprobe: real.ffprobe! };
  const lengths = { short: 6, long: 240 };
  for (const [name, seconds] of Object.entries(lengths)) execFileSync(media.ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', `testsrc2=s=320x180:r=10:d=${seconds}`, '-f', 'lavfi', '-i', `sine=d=${seconds}`, '-c:v', 'mpeg4', '-g', '10', '-c:a', 'aac', '-shortest', '-movflags', '+faststart', join(dir, `${name}.mp4`)]);
  const server = createServer((q, r) => {
    const file = join(dir, q.url!.slice(1));
    const { size } = statSync(file);
    const m = /bytes=(\d+)-(\d*)/.exec(q.headers.range ?? '');
    const [from, to] = m ? [Number(m[1]), m[2] ? Number(m[2]) : size - 1] : [0, size - 1];
    r.writeHead(m ? 206 : 200, { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'content-length': to - from + 1, ...(m ? { 'content-range': `bytes ${from}-${to}/${size}` } : {}) });
    if (q.method === 'HEAD') r.end(); else createReadStream(file, { start: from, end: to }).pipe(r);
  }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const get = (name: string, more = {}) => fetchFootage(reach(real.ytdlp!, media), { dir, media, encoders: ['libx264', 'h264_mf', 'libopenh264'], targetSeconds: 60, links: [`${at}/${name}.mp4`], rules: rulesOf(DEFAULT_SETTINGS) }, { url: `${at}/${name}.mp4`, ...more });
  try {
    const whole = await get('short');
    expect(whole.file).toBe('footage/short.mp4');
    const p = await probe(media, join(dir, whole.file));
    expect(p.seconds).toBeCloseTo(6, 0);
    expect(p.audio).not.toBeNull();
    const piece = await get('long', { from: 100, seconds: 3 });
    expect(piece.seconds).toBeGreaterThan(2);
    expect(piece.seconds).toBeLessThan(4.5);
  } finally { server.closeAllConnections(); server.close(); }
});
