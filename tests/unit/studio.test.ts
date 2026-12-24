import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findEncoders, withEncoder } from '../../src/main/studio/hardware';
import { checkFfmpegArgs, inside, makeTools } from '../../src/main/studio/mcp';
import { checkVideo, contactSheet } from '../../src/main/studio/media';
import { newer, Tools } from '../../src/main/tools';
import type { Role } from '../../src/shared/types';
import { real } from '../integration/find';

const dir = mkdtempSync(join(tmpdir(), 'hydrogen-studio-'));
const ff = (...a: string[]) => execFileSync(real.ffmpeg!, ['-y', '-v', 'error', ...a], { cwd: dir });

describe('staying inside the project folder', () => {
  it('allows files inside', () => {
    expect(inside(dir, 'a/b.py')).toBe(join(dir, 'a', 'b.py'));
    expect(() => checkFfmpegArgs(dir, ['-i', 'clips/a.mp4', '-vf', 'scale=1920:-2,drawtext=fontfile=font.ttf:text=Hi there: ok', '-map', '0:v:0', '-c:v', 'auto', 'final.mp4'])).not.toThrow();
  });
  it.each(['../x', '/etc/passwd', 'a/../../x', ...(process.platform === 'win32' ? ['C:\\Windows\\win.ini', '\\\\server\\share\\x'] : [])])('refuses %s', (p) => expect(() => inside(dir, p)).toThrow('outside'));
  it.each([
    ['-i', 'http://example.com/a.mp4'], ['-i', 'concat:../a|b'], ['-i', 'file:/etc/passwd'], ['-i', '../secret.mp4'], ['/tmp/out.mp4'],
    ['-vf', "movie='/etc/x'"], ['-vf', 'subtitles=filename=C\\:/Users/x.srt'], ['-filter_complex_script', 'f.txt'], ['-i', 'a.mp4', 'tcp://1.2.3.4:80'],
  ])('refuses %s %s', (...args) => expect(() => checkFfmpegArgs(dir, args.filter(Boolean) as string[])).toThrow());
});

describe('the tools of a specialist', () => {
  it('are only the ones it needs', () => {
    const job = { dir, format: 'video' as const, targetSeconds: 60, blender: 'b', filmcraft: 'f', media: { ffmpeg: '', ffprobe: '' }, encoders: [], gpu: false };
    const names = (role?: Role) => makeTools({ ...job, ...(role ? { role, part: role } : {}) }).map((t) => t.name).join(' ');
    expect(names()).toBe('blender narrate ffmpeg probe look check_final');
    expect(names('voice')).toBe('narrate ffmpeg probe');
    expect(names('scene')).toBe('blender ffmpeg probe look');
    expect(names('sound')).toBe('blender ffmpeg probe');
  });
});

describe('hardware acceleration', () => {
  it('tries the graphics card first and the processor after it', () => {
    const v = withEncoder(['-i', 'a', '-c:v', 'auto', 'o.mp4'], ['h264_nvenc', 'libx264']);
    expect(v.map((a) => a[3])).toEqual(['h264_nvenc', 'libx264']);
    expect(v[0].at(-1)).toBe('o.mp4');
    expect(withEncoder(['-c:v', 'copy', 'o.mp4'], ['libx264'])).toEqual([['-c:v', 'copy', 'o.mp4']]);
    expect(withEncoder(['-c:v', 'auto', 'o.mp4'], [])).toEqual([['o.mp4']]);
  });
  it.skipIf(!real.ffmpeg)('finds a working encoder with the graphics card off', async () => {
    const found = await findEncoders(real.ffmpeg!, false);
    expect(found.length).toBeGreaterThan(0);
    expect(found.join()).not.toMatch(/nvenc|amf|qsv/);
    console.log('Encoders with GPU off:', found.join(), '| with GPU on:', (await findEncoders(real.ffmpeg!, true)).join());
  });
});

describe.skipIf(!real.ffmpeg)('the check before publishing', () => {
  const media = { ffmpeg: real.ffmpeg!, ffprobe: real.ffprobe! };
  const target = { format: 'video' as const, targetSeconds: 10 };
  const enc = async () => withEncoder(['-c:v', 'auto'], await findEncoders(real.ffmpeg!, false))[0];
  it('refuses a missing, black, frozen or silent video and accepts a good one', async () => {
    expect((await checkVideo(media, dir, target)).problems.join()).toContain('final.mp4 does not exist');
    ff('-f', 'lavfi', '-i', 'testsrc2=s=1280x720', '-frames:v', '1', 'thumbnail.png');
    ff('-f', 'lavfi', '-i', 'color=black:s=1920x1080:r=24:d=10', ...await enc(), 'final.mp4');
    const bad = await checkVideo(media, dir, target);
    expect(bad.ok).toBe(false);
    expect(bad.problems.length).toBeGreaterThan(0);
    ff('-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:r=24:d=10', '-f', 'lavfi', '-i', 'sine=440:d=10', '-af', 'volume=0.5', ...await enc(), '-c:a', 'aac', 'final.mp4');
    const good = await checkVideo(media, dir, target);
    expect(good.problems).toEqual([]);
    expect(good.seconds).toBeCloseTo(10, 0);
    await contactSheet(media, join(dir, 'final.mp4'), join(dir, 'sheet.jpg'), 10);
    expect(readFileSync(join(dir, 'sheet.jpg')).subarray(0, 2).toString('hex')).toBe('ffd8');
  });
});

describe('installing programs', () => {
  it('compares versions by number', () => expect(['4.10', '4.5', '5.0.1', '5.0'].sort(newer)).toEqual(['4.5', '4.10', '5.0', '5.0.1']));
  it.skipIf(process.platform !== 'win32' && !existsSync('/usr/bin/bsdtar'))('unpacks a good download and throws away a changed one', async () => {
    const src = join(dir, 'pack', 'tool-1.0'); mkdirSync(src, { recursive: true });
    const exe = process.platform === 'win32' ? 'tool.exe' : 'tool';
    writeFileSync(join(src, exe), 'program');
    execFileSync(process.platform === 'win32' ? join(process.env.SystemRoot!, 'System32', 'tar.exe') : 'bsdtar', ['-a', '-cf', join(dir, 'p.zip'), '-C', join(dir, 'pack'), 'tool-1.0']);
    const body = readFileSync(join(dir, 'p.zip'));
    const server = createServer((_, r) => r.end(body)).listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/p.zip`;
    const home = join(dir, 'tools');
    const t = new Tools(home, [], () => {});
    await expect(t.unpack(url, '0'.repeat(64), join(home, 'x'), exe, () => {})).rejects.toThrow('checksum');
    expect(readdirSync(home)).toEqual([]);
    await t.unpack(url, createHash('sha256').update(body).digest('hex'), join(home, 'x'), exe, () => {});
    expect(readFileSync(join(home, 'x', exe), 'utf8')).toBe('program');
    expect(readdirSync(home)).toEqual(['x']);
    server.close();
  });
});
