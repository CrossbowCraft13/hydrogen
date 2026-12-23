import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Format, Line, Piece } from '../../shared/types';
import { checkScene, probe, type MediaTools } from './media';

/** The only folder a specialist may write to. */
export const folderOf = (p: Pick<Piece, 'id' | 'role'>) => (p.role === 'scene' ? `scenes/${p.id}` : p.role === 'model' ? `models/${p.id}` : p.role);
/** What the others take from it. */
export const fileOf = (p: Pick<Piece, 'id' | 'role'>) => `${folderOf(p)}/${{ scene: 'scene.mp4', model: `${p.id}.blend`, voice: 'lines.json', sound: 'mix.wav', thumbnail: 'thumbnail.png' }[p.role]}`;
/** The recording of one line, counted from 1. */
export const voiceFile = (n: number) => `voice/${String(n).padStart(2, '0')}.wav`;

export interface Plan { format: Format; pieces: Piece[]; lines: Line[] }

/** When each scene starts in the finished video, and how long all of them are. */
export function timeline(pieces: Piece[]): { starts: Map<string, number>; total: number } {
  const starts = new Map<string, number>();
  let total = 0;
  for (const p of pieces) if (p.role === 'scene') { starts.set(p.id, total); total += p.seconds; }
  return { starts, total: Math.round(total * 1000) / 1000 };
}

/** Every line with its time in the whole video, in order. */
export function spoken({ pieces, lines }: Pick<Plan, 'pieces' | 'lines'>) {
  const { starts } = timeline(pieces);
  return lines.map((l) => ({ ...l, start: (starts.get(l.scene) ?? 0) + l.at })).sort((a, b) => a.start - b.start).map((l, n) => ({ ...l, file: voiceFile(n + 1) }));
}

/** Looks if a piece is there and fits. Only what can be measured: how good it is, the supervisor decides. */
export async function checkPiece(tools: MediaTools, dir: string, p: Piece, plan: Plan): Promise<string[]> {
  const file = join(dir, fileOf(p));
  if (p.role === 'scene') return checkScene(tools, file, plan.format, p.seconds);
  if (p.role === 'model') {
    const folder = join(dir, folderOf(p));
    // A drawing is as good as a 3D model, where the look is flat.
    return existsSync(folder) && readdirSync(folder).some((f) => /\.(blend|png|svg|webp)$/i.test(f)) ? [] : [`There is no ${p.id}.blend and no picture in models/${p.id}.`];
  }
  if (p.role === 'thumbnail') {
    const t = existsSync(file) ? await probe(tools, file).catch(() => null) : null;
    return !t?.video ? ['The file does not exist.'] : t.video.width < 1280 || t.video.width / t.video.height < 1.7 ? [`It is ${t.video.width}x${t.video.height}. It has to be 1280x720.`] : [];
  }
  const { total } = timeline(plan.pieces);
  if (p.role === 'sound') {
    const s = existsSync(file) ? await probe(tools, file).catch(() => null) : null;
    return !s?.audio ? ['The file does not exist.'] : Math.abs(s.seconds - total) > 1 ? [`It runs ${s.seconds.toFixed(1)} seconds instead of ${total.toFixed(1)}.`] : [];
  }
  const lines = spoken(plan);
  const seconds = await Promise.all(lines.map(async (l) => (existsSync(join(dir, l.file)) ? (await probe(tools, join(dir, l.file)).catch(() => null))?.seconds ?? 0 : 0)));
  const problems = lines.flatMap((l, n) => {
    if (!seconds[n]) return [`${l.file} does not exist.`];
    const room = (lines[n + 1]?.start ?? total) - l.start;
    return seconds[n] > room + .05 ? [`${l.file} runs ${seconds[n].toFixed(1)} seconds, but there are only ${room.toFixed(1)} until ${lines[n + 1] ? 'the next line' : 'the end'}.`] : [];
  });
  if (!problems.length) writeFileSync(file, JSON.stringify(lines.map((l, n) => ({ file: l.file, start: l.start, seconds: seconds[n], scene: l.scene, text: l.text })), null, 1));
  return problems;
}
