import type { Piece, Role } from '../../shared/types';

/**
 * How to get one job done in each ArtCraft app. Every step here was run against the versions in resources/craft.json.
 * Without this, Claude does everything in Blender, because that is the only way its instructions describe.
 */
const HOW: Record<string, string> = {
  EffectCraft: `EffectCraft makes everything flat that moves: words, numbers, charts, maps, diagrams, icons, light effects, and the finish of a rendered picture.
  command_run {id, params}: comp.new {name, width, height, frameRate: 30, duration} > file.import {paths: [...]} > layer.addItem {item: "file name"} > layer.newText {text, size, fill, position: [x, y], justify: "center"} and layer.newShape {kind: "rounded", size: [w, h], fill, position}.
  Move things with add_keyframe {layer, path: "transform/position", keys: [{time, value}], interpolation: "easyEase"} (also transform/scale, transform/rotation, transform/opacity). anim.applyBuiltinPreset {preset, layers: [id]} has ready moves such as fadeIn, wipeInFromLeft, cardFlipIn, lineSweepIn, floatUpDown and pulse, and backgrounds. effect.apply {effect: "Glow", layers: [id]} adds effects, list_effects names them.
  Look with render_frame {time}. Write the file with renderQueue.add {comp, format: "h264", output: "full path.mp4", bitrate: 20000}, then renderQueue.render {}.`,
  AniCraft: `AniCraft draws and animates flat characters and cartoons, frame by frame or with tweens and bones.
  anicraft_run {command, params}: file.new {width, height, fps: 30} > doc.set_stage {background} > layer.new {name} for each thing that moves > draw.ellipse, draw.rect, draw.path {d, fill, stroke} > modify.convert_to_symbol {name} > timeline.insert_frame {frame: last, all_layers: true} > timeline.goto {frame: 0} > timeline.create_motion_tween {} > motion.set_key {property: "x", value, frame} (also y, scale_x, scale_y, rotation, alpha) and motion.set_ease {easing}. layer.set_parent and bone.add make limbs follow. Frames count from 0. anicraft_run_script runs many in one go.
  Look with anicraft_render {frame}. Write the file with file.export_video {path: "full path.webm"}. It cannot write .mp4 here, so then make the .mp4 with the ffmpeg tool: ["-i", "drawn.webm", "-c:v", "auto", "scene.mp4"], with paths inside the project folder.`,
  SoundCraft: `SoundCraft is the studio for music and mixing.
  execute {command, params}: event.tempo {bpm} > track.new {kind: "instrument", name, format: "stereo", instrument: "subtractive_synth" or "drum_synth"} > midi.new_clip {track, start: {seconds}, length: {seconds}} > midi.note_add {clip, pitch, start_ticks, length_ticks, velocity} (960 ticks are one beat). batch {calls: [{command, params}]} writes many notes in one go. mix.instrument {track, plugin, params} shapes the tone, mix.insert {track, plugin: "plate_reverb" | "compressor" | "eq_7band" | "chorus"} adds effects.
  import_audio {path, at: {seconds}} puts the narration and effects in their places. Lower the music under the voice with automation.set_point {track, param: "volume", at: {seconds}, value: dB}.
  bounce_mix {path: "full path.wav", start: {seconds: 0}, end: {seconds}} writes the file and tells you its loudness (LUFS). Change mix.volume {tracks, db} until that is right.`,
  PhotoCraft: `PhotoCraft finishes pictures: big words with outline and shadow, color, cut-outs, light.
  doc_open {path} > command_run {id, params}: type.create {x, y, text, size, color, font, name} > layer.layerStyle.stroke {size, color} > layer.layerStyle.dropShadow {distance, size, opacity} or layer.layerStyle.outerGlow > layer.newAdjustmentLayer.vibrance {vibrance}, curves or levels. doc_place {path} adds another picture as a layer.
  Look with render_preview {}. Write the file with doc_export {path: "full path.png"}.`,
  FilmCraft: `FilmCraft is the editing table, where the video is put together.
  command_run {id, params}: file.newSequence {name, width, height, fps: 30, video: 2, audio: 3} > media_import {paths: [...]} gives item ids > timeline.place {items: [scenes in order], track: "V1", audioTrack: "A1", seconds: 0} > timeline.place {item: the mix, track: "A2", seconds: 0} > clip.audioGain {clips: [the scenes' sound], mode: "set", db: -14} > sequence.applyVideoTransition {clip, effect: "cross_dissolve", frames: 12, edge: "in", align: "center"} where a soft change fits. It does not change the times.
  Look with render_frame {seconds}. Write the file with file.exportMedia {path: "full path.mp4", format: "h264", bitrateKbps: 16000, loudnessLufs: -16, hardwareEncoding: "auto", wait: true}.`,
  VectorCraft: 'VectorCraft draws clean shapes, icons and lettering.',
  MaterialCraft: 'MaterialCraft makes materials.',
  TextureCraft: 'TextureCraft paints textures.',
};

export const nameOf = (id: string) => id.replace(/^./, (x) => x.toUpperCase()).replace('craft', 'Craft');

/** Only the apps that a specialist needs. Every other one would cost time to start and to read about. */
export function appsOf(p: Pick<Piece, 'role' | 'app'>): string[] {
  const by: Record<Role, string[]> = {
    voice: [], model: ['MaterialCraft', 'TextureCraft', 'VectorCraft'], scene: [...(p.app === 'anicraft' ? ['AniCraft'] : []), 'EffectCraft', 'VectorCraft'],
    sound: ['SoundCraft'], thumbnail: ['PhotoCraft', 'VectorCraft'],
  };
  return by[p.role];
}
export const craftFor = <T extends { id: string }>(p: Pick<Piece, 'role' | 'app'>, craft: T[]) => craft.filter((c) => appsOf(p).includes(nameOf(c.id)));

/** The part of the instructions about the connected apps. */
export function appList(craft: string[], dir: string, blender = true): string {
  const others = blender ? 'Blender or ffmpeg' : 'ffmpeg';
  return craft.length ? `
# The ArtCraft apps
They are connected and yours to use${blender ? ', as much as Blender' : ''}. Each does its own job better and faster than ${others} would. "a > b" means first a, then b. Files need their full path inside ${dir}. When a command refuses, its answer names the right parameters, and each app can list its commands.
${craft.flatMap((c) => (HOW[c] ? [`- ${HOW[c]}`] : [])).join('\n')}
If one of them does not start or fails twice at the same step, do that step with ${others}.
` : '';
}

/** Which programs can make a scene here. */
export const sceneApps = (craft: string[], blender = true): NonNullable<Piece['app']>[] => [...(blender ? ['blender' as const] : []), ...(craft.includes('EffectCraft') ? ['effectcraft' as const] : []), ...(craft.includes('AniCraft') ? ['anicraft' as const] : [])];
