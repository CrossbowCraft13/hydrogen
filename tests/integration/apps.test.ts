import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { afterEach, describe, expect, it } from 'vitest';
import { findEncoders, withEncoder } from '../../src/main/studio/hardware';
import { probe } from '../../src/main/studio/media';
import { Tools, type CraftApp } from '../../src/main/tools';
import { find, real } from './find';

// The instructions for Claude name exact steps for each ArtCraft app. These tests take the same steps in the real apps.

const APPS = JSON.parse(readFileSync('resources/craft.json', 'utf8')) as CraftApp[];
const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'hydrogen-apps-'));
const at = (f: string) => join(dir, f);
const media = { ffmpeg: real.ffmpeg!, ffprobe: real.ffprobe! };
const ff = (...a: string[]) => execFileSync(real.ffmpeg!, ['-y', '-v', 'error', ...a]);
const local = process.env.LOCALAPPDATA ?? '';
const cli = (id: string) => find(`${id}-cli`, ...(process.env.HYDROGEN_CRAFT_DIR ?? '').split(process.platform === 'win32' ? ';' : ':'), join(local, 'Storytold', 'craft', 'bin'));

let child: ChildProcess | null = null;
afterEach(() => { child?.kill(); child = null; });

/** Talks to an app the way Claude Code does. The app is started exactly as Hydrogen tells Claude Code to start it. */
async function open(id: string) {
  process.env.HYDROGEN_CRAFT_DIR = [process.env.HYDROGEN_CRAFT_DIR, dirname(cli(id)!)].filter(Boolean).join(process.platform === 'win32' ? ';' : ':');
  const server = new Tools(join(dir, 'none'), APPS, () => {}).craftServers(dir, real.ffmpeg!).find((s) => s.id === id)!;
  // Hydrogen's ffmpeg is not on the PATH of the owner's computer, so it is not here either.
  const c = child = spawn(server.command, server.args, { cwd: dir, env: { ...process.env, PATH: process.platform === 'win32' ? process.env.SystemRoot : '/nowhere', ...server.env }, stdio: ['pipe', 'pipe', 'ignore'] });
  c.setMaxListeners(0);
  const waiting = new Map<number, (m: any) => void>();
  createInterface({ input: c.stdout! }).on('line', (l) => { const m = JSON.parse(l); waiting.get(m.id)?.(m); });
  let n = 0;
  const ask = (method: string, params: object) => new Promise<any>((done, no) => { const i = ++n; waiting.set(i, done); c.once('exit', () => no(new Error(`${id} ended`))); c.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id: i, method, params })}\n`); });
  await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  c.stdin!.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  return async (tool: string, args: object): Promise<any> => {
    const { result, error } = await ask('tools/call', { name: tool, arguments: args });
    const text = (result?.content ?? []).map((x: { text?: string }) => x.text ?? '').join('');
    if (error || result.isError) throw new Error(`${tool} ${JSON.stringify(args)}: ${error?.message ?? text}`);
    try { return JSON.parse(text); } catch { return text; }
  };
}

const has = (id: string) => Boolean(real.ffmpeg && real.ffprobe && cli(id));

describe('the steps that Claude is told to take in the ArtCraft apps', () => {
  it.skipIf(!has('effectcraft'))('EffectCraft finishes a rendered picture with words', { timeout: 180_000 }, async () => {
    ff('-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=1', '-pix_fmt', 'yuv420p', at('picture.mp4'));
    const call = await open('effectcraft');
    const run = (id: string, params: object) => call('command_run', { id, params });
    await run('comp.new', { name: 'Scene', width: 640, height: 360, frameRate: 30, duration: 1 });
    await run('file.import', { paths: [at('picture.mp4')] });
    await run('layer.addItem', { item: 'picture.mp4' });
    const { layer } = await run('layer.newText', { text: 'Three hearts', size: 50, fill: '#ffffff', position: [320, 300], justify: 'center' });
    await run('layer.newShape', { kind: 'rounded', size: [200, 40], fill: '#ff8844', position: [320, 60] });
    await call('add_keyframe', { layer, path: 'transform/position', keys: [{ time: 0, value: [320, 340] }, { time: .5, value: [320, 300] }], interpolation: 'easyEase' });
    for (const [path, value] of [['transform/scale', [90, 90]], ['transform/rotation', 3], ['transform/opacity', 80]] as const) await call('add_keyframe', { layer, path, keys: [{ time: 0, value }] });
    for (const preset of ['fadeIn', 'wipeInFromLeft', 'cardFlipIn', 'lineSweepIn', 'floatUpDown', 'pulse']) await run('anim.applyBuiltinPreset', { preset, layers: [layer] });
    await run('effect.apply', { effect: 'Glow', layers: [layer] });
    await call('render_frame', { time: .8 });
    await run('renderQueue.add', { comp: 'Scene', format: 'h264', output: at('scene.mp4'), bitrate: 20000 });
    await run('renderQueue.render', {});
    expect((await probe(media, at('scene.mp4'))).seconds).toBeCloseTo(1, 1);
  });

  it.skipIf(!has('anicraft'))('AniCraft animates a drawing and finds ffmpeg', { timeout: 120_000 }, async () => {
    const call = await open('anicraft');
    const run = (command: string, params: object) => call('anicraft_run', { command, params });
    await run('file.new', { width: 640, height: 360, fps: 30 });
    await run('doc.set_stage', { background: '#0b1f3a' });
    await run('layer.new', { name: 'Fish' });
    await run('draw.ellipse', { x: 60, y: 120, w: 90, h: 60, fill: '#ff8844' });
    await run('draw.path', { d: 'M60 150 L20 120 L20 180 Z', fill: '#ff8844' });
    await run('layer.select', { index: 0, select: true });
    await run('modify.convert_to_symbol', { name: 'Fish' });
    await run('timeline.insert_frame', { frame: 29, all_layers: true });
    await run('timeline.goto', { frame: 0 });
    await run('timeline.create_motion_tween', {});
    for (const [property, value] of [['x', 400], ['y', 60], ['scale_x', 1.2], ['scale_y', 1.2], ['rotation', 20], ['alpha', 80]] as const) await run('motion.set_key', { property, value, frame: 29 });
    await run('motion.set_ease', { easing: 'QuadIn' });
    await call('anicraft_render', { frame: 15 });
    await run('file.export_video', { path: at('drawn.webm') });
    const [args] = withEncoder(['-i', at('drawn.webm'), '-c:v', 'auto', at('drawn.mp4')], await findEncoders(real.ffmpeg!, false));
    ff(...args);
    expect((await probe(media, at('drawn.mp4'))).seconds).toBeCloseTo(1, 1);
  });

  it.skipIf(!has('soundcraft'))('SoundCraft composes, lowers the music under the voice and bounces', { timeout: 120_000 }, async () => {
    ff('-f', 'lavfi', '-i', 'sine=f=300:d=1', '-ar', '48000', at('voice.wav'));
    const call = await open('soundcraft');
    const run = (command: string, params: object) => call('execute', { command, params });
    await run('event.tempo', { bpm: 60 });
    await run('track.new', { kind: 'instrument', name: 'Pad', format: 'stereo', instrument: 'subtractive_synth' });
    await run('track.new', { kind: 'instrument', name: 'Drums', format: 'stereo', instrument: 'drum_synth' });
    const { clip, end } = await run('midi.new_clip', { track: 'Pad', start: { seconds: 0 }, length: { seconds: 4 } });
    expect(end).toBe(4 * 48_000);
    await call('batch', { calls: [57, 60, 64].map((pitch) => ({ command: 'midi.note_add', params: { clip, pitch, start_ticks: 0, length_ticks: 4 * 960, velocity: 90 } })) });
    await run('mix.instrument', { track: 'Pad', plugin: 'subtractive_synth', params: { cutoff: 1200 } });
    for (const plugin of ['plate_reverb', 'compressor', 'eq_7band', 'chorus']) await run('mix.insert', { track: 'Pad', plugin });
    await call('import_audio', { path: at('voice.wav'), at: { seconds: 2 } });
    for (const [seconds, value] of [[1.8, 0], [2, -30]] as const) await run('automation.set_point', { track: 'Pad', param: 'volume', at: { seconds }, value });
    await run('mix.volume', { tracks: ['Drums'], db: -6 });
    const r = await call('bounce_mix', { path: at('mix.wav'), start: { seconds: 0 }, end: { seconds: 4 } });
    expect(r.seconds).toBeCloseTo(4, 1);
    expect(r.lufs).toBeGreaterThan(-60);
  });

  it.skipIf(!has('photocraft'))('PhotoCraft puts big words on a thumbnail', { timeout: 120_000 }, async () => {
    ff('-f', 'lavfi', '-i', 'testsrc2=s=1280x720', '-frames:v', '1', at('subject.png'));
    const call = await open('photocraft');
    const run = (id: string, params: object) => call('command_run', { id, params });
    await call('doc_open', { path: at('subject.png') });
    await run('type.create', { x: 80, y: 420, text: 'WHY?', size: 170, color: '#ffffff', name: 'Words' });
    await run('layer.layerStyle.stroke', { size: 10, color: '#101010' });
    await run('layer.layerStyle.dropShadow', { distance: 12, size: 18, opacity: 70 });
    await run('layer.layerStyle.outerGlow', { size: 18 });
    await run('layer.newAdjustmentLayer.vibrance', { vibrance: 30 });
    await call('doc_place', { path: at('subject.png') });
    await call('render_preview', {});
    await call('doc_export', { path: at('thumbnail.png') });
    expect((await probe(media, at('thumbnail.png'))).video).toMatchObject({ width: 1280, height: 720 });
  });

  it.skipIf(!has('filmcraft'))('FilmCraft joins scenes and sound without changing the times', { timeout: 180_000 }, async () => {
    for (const [n, f] of [[1, 300], [2, 500]]) ff('-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=2', '-f', 'lavfi', '-i', `sine=f=${f}:d=2`, '-pix_fmt', 'yuv420p', at(`s${n}.mp4`));
    ff('-f', 'lavfi', '-i', 'sine=f=220:d=4', '-ar', '48000', '-ac', '2', at('whole.wav'));
    const call = await open('filmcraft');
    const run = (id: string, params: object) => call('command_run', { id, params });
    await run('file.newSequence', { name: 'Video', width: 640, height: 360, fps: 30, video: 2, audio: 3 });
    const { items } = await call('media_import', { paths: ['s1.mp4', 's2.mp4', 'whole.wav'].map(at) });
    const { placed } = await run('timeline.place', { items: items.slice(0, 2), track: 'V1', audioTrack: 'A1', seconds: 0 });
    await run('timeline.place', { item: items[2], track: 'A2', seconds: 0 });
    await run('clip.audioGain', { clips: [placed[0][1], placed[1][1]], mode: 'set', db: -14 });
    await run('sequence.applyVideoTransition', { clip: placed[1][0], effect: 'cross_dissolve', frames: 12, edge: 'in', align: 'center' });
    await call('render_frame', { seconds: 2 });
    await run('file.exportMedia', { path: at('final.mp4'), format: 'h264', bitrateKbps: 16000, loudnessLufs: -16, hardwareEncoding: 'auto', wait: true });
    expect(existsSync(at('final.mp4'))).toBe(true);
    const p = await probe(media, at('final.mp4'));
    expect(p.seconds).toBeCloseTo(4, 1);
    expect(p.audio).toBeTruthy();
  });
});
