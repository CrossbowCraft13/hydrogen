import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { run } from '../proc';
import type { Format } from '../../shared/types';

export interface MediaTools { ffmpeg: string; ffprobe: string }

export interface Probe {
  seconds: number;
  video: { width: number; height: number; fps: number; codec: string } | null;
  audio: { codec: string; sampleRate: number } | null;
}

export async function probe(tools: MediaTools, file: string): Promise<Probe> {
  const r = await run(tools.ffprobe, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file], { timeoutMs: 60_000 });
  if (r.code !== 0) throw new Error(`This file could not be read as media: ${r.stderr.trim().slice(0, 300)}`);
  const info = JSON.parse(r.stdout);
  const v = info.streams?.find((s: { codec_type: string }) => s.codec_type === 'video');
  const a = info.streams?.find((s: { codec_type: string }) => s.codec_type === 'audio');
  const [num, den] = String(v?.avg_frame_rate ?? '0/1').split('/').map(Number);
  return {
    seconds: Number(info.format?.duration ?? v?.duration ?? a?.duration ?? 0),
    video: v ? { width: v.width, height: v.height, fps: den ? num / den : 0, codec: v.codec_name } : null,
    audio: a ? { codec: a.codec_name, sampleRate: Number(a.sample_rate) } : null,
  };
}

/** Pulls `key: number` pairs out of ffmpeg's detector log lines. */
function numbers(log: string, key: string): number[] {
  return [...log.matchAll(new RegExp(`${key}[:=]\\s*(-?[\\d.]+)`, 'g'))].map((m) => Number(m[1]));
}

/** What was measured in the file, for judging it by facts. */
export interface Measures { seconds: number; frozen: number; silent: number; black: number; /** Average volume in dB. null without sound. */ loudness: number | null; cuts: number }

export interface QualityReport { ok: boolean; problems: string[]; seconds: number; measures: Measures | null }

export interface QualityTarget { format: Format; targetSeconds: number }

/**
 * The finished-video gate. It only checks things that are objectively broken (wrong shape,
 * silence, black or frozen picture). Taste is Hermes' job, after publishing.
 */
export async function checkVideo(tools: MediaTools, dir: string, target: QualityTarget): Promise<QualityReport> {
  const file = join(dir, 'final.mp4');
  if (!existsSync(file)) return { ok: false, problems: ['final.mp4 does not exist.'], seconds: 0, measures: null };
  const problems: string[] = [];

  let p: Probe;
  try { p = await probe(tools, file); } catch (e) { return { ok: false, problems: [(e as Error).message], seconds: 0, measures: null }; }
  const { seconds } = p;
  let measures: Measures | null = null;

  if (!p.video) problems.push('There is no picture.');
  else {
    const { width, height, fps } = p.video;
    if (target.format === 'video' && (width / height < 1.7 || height < 720)) problems.push(`The frame is ${width}x${height}. Export 1920x1080.`);
    if (target.format === 'short' && (height / width < 1.7 || width < 720)) problems.push(`The frame is ${width}x${height}. Export 1080x1920.`);
    if (fps < 23) problems.push(`The frame rate is ${fps.toFixed(1)}. Use at least 24.`);
  }
  if (target.format === 'short' && seconds > 180) problems.push('A Short cannot be longer than 180 seconds.');
  if (seconds < Math.max(5, target.targetSeconds * 0.6) || seconds > target.targetSeconds * 1.6) {
    problems.push(`It runs ${seconds.toFixed(0)} seconds. The brief asks for about ${target.targetSeconds}.`);
  }
  if (!p.audio) problems.push('There is no sound.');

  if (p.video) {
    const args = ['-hide_banner', '-nostats', '-i', file, '-vf', 'scale=320:-2,blackdetect=d=0.7:pix_th=0.08,freezedetect=n=-55dB:d=3,scdet=threshold=12'];
    if (p.audio) args.push('-af', 'silencedetect=n=-45dB:d=2,volumedetect');
    const r = await run(tools.ffmpeg, [...args, '-f', 'null', '-'], { timeoutMs: 30 * 60_000 });
    if (r.code !== 0) problems.push('The file is damaged and does not play to the end.');
    const log = r.stderr;
    const black = numbers(log, 'black_duration');
    const firstBlack = /black_start:0(\.0*)?\s/.test(log) ? black[0] : 0;
    // A freeze or silence that runs to the end never logs its duration, so close it here.
    const durations = (kind: string) => {
      const d = numbers(log, `${kind}_duration`);
      const starts = numbers(log, `${kind}_start`);
      if (starts.length > d.length) d.push(seconds - starts[starts.length - 1]);
      return d;
    };
    const freeze = durations('freeze');
    const silence = durations('silence');
    const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
    measures = { seconds, frozen: sum(freeze), silent: sum(silence), black: sum(black), loudness: p.audio ? numbers(log, 'mean_volume')[0] ?? null : null, cuts: numbers(log, 'lavfi\\.scd\\.time').length };
    if (firstBlack > 1) problems.push(`It opens on ${firstBlack.toFixed(1)} seconds of black. Start on the hook.`);
    if (sum(black) > seconds * 0.2) problems.push(`${sum(black).toFixed(0)} seconds are black.`);
    if (Math.max(0, ...freeze) > 8 || sum(freeze) > seconds * 0.35) problems.push(`The picture is frozen for ${sum(freeze).toFixed(0)} seconds. Keep something moving.`);
    if (p.audio) {
      const mean = numbers(log, 'mean_volume')[0] ?? -99;
      if (mean < -38) problems.push(`The sound is almost silent (${mean} dB average). Aim for about -16.`);
      else if (Math.max(0, ...silence) > 8 || sum(silence) > seconds * 0.5) problems.push(`${sum(silence).toFixed(0)} seconds are silent.`);
    }
  }

  const thumb = join(dir, 'thumbnail.png');
  if (target.format === 'video') {
    if (!existsSync(thumb)) problems.push('thumbnail.png is missing. Make one at 1280x720.');
    else {
      const t = await probe(tools, thumb).catch(() => null);
      if (!t?.video || t.video.width < 1280 || t.video.width / t.video.height < 1.7) problems.push('thumbnail.png must be 1280x720.');
      if (statSync(thumb).size > 40_000_000) problems.push('thumbnail.png is over 40 MB.');
    }
  }
  return { ok: problems.length === 0, problems, seconds, measures };
}

/** The gate for one scene of a team: the right shape and length, and something to see. */
export async function checkScene(tools: MediaTools, file: string, format: Format, wanted: number): Promise<string[]> {
  if (!existsSync(file)) return ['The file does not exist.'];
  const p = await probe(tools, file).catch(() => null);
  if (!p?.video) return ['There is no picture in it.'];
  const out: string[] = [];
  const ratio = p.video.width / p.video.height;
  if (format === 'video' ? ratio < 1.7 : ratio > .6) out.push(`The frame is ${p.video.width}x${p.video.height}. It has to be ${format === 'video' ? '1920x1080' : '1080x1920'}.`);
  else if (Math.min(p.video.width, p.video.height) < 720) out.push(`It is only ${p.video.width}x${p.video.height}. Render it at full size.`);
  if (Math.abs(p.seconds - wanted) > Math.max(1, wanted * .15)) out.push(`It runs ${p.seconds.toFixed(1)} seconds instead of ${wanted.toFixed(1)}.`);
  const r = await run(tools.ffmpeg, ['-hide_banner', '-nostats', '-i', file, '-an', '-vf', 'scale=320:-2,blackdetect=d=0.7:pix_th=0.08', '-f', 'null', '-'], { timeoutMs: 15 * 60_000 });
  if (r.code !== 0) out.push('The file is damaged and does not play to the end.');
  else if (numbers(r.stderr, 'black_duration').reduce((a, b) => a + b, 0) > p.seconds * .5) out.push('Most of it is black.');
  return out;
}

/** One JPEG holding evenly spaced frames, so a whole video can be judged from a single image. */
export async function contactSheet(tools: MediaTools, file: string, out: string, seconds: number) {
  const n = 12;
  const r = await run(tools.ffmpeg, [
    '-y', '-v', 'error', '-i', file, '-vf', `fps=${n}/${Math.max(seconds, 1)},scale=480:-2,tile=4x3:padding=6:color=white`, '-frames:v', '1', '-q:v', '4', out,
  ], { timeoutMs: 15 * 60_000 });
  if (r.code !== 0 || !existsSync(out)) throw new Error(`Could not make a contact sheet: ${r.stderr.slice(-300)}`);
}

/** Several pictures on one sheet, four in a row. */
export async function tile(tools: MediaTools, pictures: string[], out: string) {
  if (!pictures.length) throw new Error('There are no pictures.');
  const same = pictures.map((_, i) => `[${i}:v]scale=480:270:force_original_aspect_ratio=decrease,pad=480:270:(ow-iw)/2:(oh-ih)/2,setsar=1[p${i}]`).join(';');
  const place = pictures.map((_, i) => `${(i % 4) * 486}_${Math.floor(i / 4) * 276}`).join('|');
  const all = pictures.length === 1 ? '[p0]null[o]' : `${pictures.map((_, i) => `[p${i}]`).join('')}xstack=inputs=${pictures.length}:layout=${place}:fill=white[o]`;
  const r = await run(tools.ffmpeg, ['-y', '-v', 'error', ...pictures.flatMap((p) => ['-i', p]), '-filter_complex', `${same};${all}`, '-map', '[o]', '-frames:v', '1', '-q:v', '4', out], { timeoutMs: 120_000 });
  if (r.code !== 0 || !existsSync(out)) throw new Error(`The pictures could not be put together: ${r.stderr.slice(-300)}`);
}
