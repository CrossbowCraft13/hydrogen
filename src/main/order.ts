import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { copyFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { EMPTY_ORDER, PICTURE_PROGRAMS, type MediaFile, type Order } from '../shared/types';
import { slug } from './keep';
import { run } from './proc';
import { probe, type MediaTools } from './studio/media';

const KINDS: Record<MediaFile['kind'], string[]> = {
  picture: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'], video: ['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v'], sound: ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg'],
};
export const MEDIA_TYPES = Object.values(KINDS).flat();
const MOST = 30;

/** Copies the owner's files next to the order, with plain names that every program can read. A file that cannot be read is left out, and named. */
export async function takeMedia(tools: MediaTools, folder: string, previews: string, paths: string[], have: MediaFile[]): Promise<{ added: MediaFile[]; refused: string[] }> {
  mkdirSync(folder, { recursive: true });
  mkdirSync(previews, { recursive: true });
  const added: MediaFile[] = [];
  const refused: string[] = [];
  for (const path of paths) {
    const ext = extname(path).slice(1).toLowerCase();
    const kind = (Object.keys(KINDS) as MediaFile['kind'][]).find((k) => KINDS[k].includes(ext));
    if (!kind || have.length + added.length >= MOST) { refused.push(basename(path)); continue; }
    const name = slug(basename(path, extname(path))) || kind;
    const taken = (f: string) => [...have, ...added].some((m) => m.file === f);
    let file = `${name}.${ext}`;
    for (let n = 2; taken(file); n++) file = `${name}-${n}.${ext}`;
    const to = join(folder, file);
    try {
      await copyFile(path, to);
      const p = await probe(tools, to);
      if (kind === 'sound' ? !p.audio : !p.video) throw new Error('There is nothing in it.');
      const { width = null, height = null } = kind === 'sound' ? {} : p.video!;
      added.push({ file, kind, bytes: statSync(to).size, seconds: kind === 'picture' ? null : p.seconds, width, height, sound: kind === 'video' && Boolean(p.audio) });
      // Only for the window. Without it a symbol is shown.
      if (kind !== 'sound') await run(tools.ffmpeg, ['-y', '-v', 'error', '-i', to, '-frames:v', '1', '-vf', 'scale=240:240:force_original_aspect_ratio=increase,crop=240:240', '-q:v', '5', join(previews, `${file}.jpg`)], { timeoutMs: 60_000 });
    } catch {
      rmSync(to, { force: true });
      refused.push(basename(path));
    }
  }
  return { added, refused };
}

const LENGTHS = { video: [10, 1800], short: [10, 170] } as const;

/** Takes over what the window sends, and nothing that is not an answer to one of the questions. */
export function answered(o: Order, patch: Partial<Order>, programs: string[]): Order {
  const next = { ...EMPTY_ORDER, ...o };
  if (typeof patch.about === 'string') next.about = patch.about.trim().slice(0, 4000);
  if (typeof patch.use === 'string') next.use = patch.use.trim().slice(0, 2000);
  if (patch.format === 'video' || patch.format === 'short') { if (patch.format !== next.format) next.seconds = null; next.format = patch.format; }
  if (patch.seconds === null) next.seconds = null;
  if (typeof patch.seconds === 'number') { const [low, high] = LENGTHS[next.format]; next.seconds = Math.min(high, Math.max(low, Math.round(patch.seconds))); }
  if (typeof patch.narration === 'boolean') next.narration = patch.narration;
  if (Array.isArray(patch.without)) next.without = programs.filter((id) => patch.without!.includes(id));
  return next;
}

/** Why an order cannot be made yet, or null. */
export function unready(o: Order): string | null {
  if (o.about.trim().length < 10) return 'Say in a sentence or two what the video should be about.';
  if (PICTURE_PROGRAMS.every((id) => o.without.includes(id))) return 'Leave Blender, EffectCraft or AniCraft on. One of them has to make the pictures.';
  return null;
}

/** A title as a file name that Windows accepts. */
export const fileName = (title: string) => `${title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 100) || 'Video'}.mp4`;

/** A finished video, where the owner wants it. */
export async function saveCopy(from: string, to: string) {
  if (!existsSync(from)) throw new Error('The video file is not there any more.');
  await copyFile(from, to);
}
