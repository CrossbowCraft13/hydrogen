import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { freemem, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';

const GB = 1024 ** 3;
/** What a Blender needs that has only just started and does not show in the free memory yet. */
const COMING = 2 * GB;
const YOUNG_MS = 20_000;
/** Each open Blender's file is touched this often. Windows gives the number of an ended process to another one, so that it is alive says little. */
const TOUCH_MS = 30_000;
const GONE_MS = 5 * TOUCH_MS;

export interface Room { dir: string; free: () => number; total: number; pollMs: number; /** One at a time, however much memory there is. */ alone: () => boolean }
const HERE: Room = { dir: join(tmpdir(), 'hydrogen-blenders'), free: freemem, total: totalmem(), pollMs: 1000, alone: () => false };

/** A quarter of the memory is left to the owner and to everything else on the computer. */
export const isTight = (free = freemem(), total = totalmem()) => free < total / 4;

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };

/** How long ago each open Blender was started, for all videos and channels. Every one has a file, named after the process that watches it. */
function others(dir: string): number[] {
  return readdirSync(dir).flatMap((name) => {
    const file = join(dir, name);
    const s = statSync(file, { throwIfNoEntry: false });
    if (!s) return [];
    if (!alive(Number(name.split('-')[0])) || Date.now() - s.mtimeMs > GONE_MS) { rmSync(file, { force: true }); return []; }
    try { return [Date.now() - Number(readFileSync(file, 'utf8'))]; } catch { return []; }
  });
}

let next = 0;
/**
 * Waits until there is memory for one more Blender. When no other is open it starts at once, and after `maxMs` it starts anyway,
 * so nothing can block for good. Call what it returns when Blender has ended.
 */
export async function makeRoom(maxMs: number, waiting: () => void, room: Partial<Room> = {}): Promise<() => void> {
  const { dir, free, total, pollMs, alone } = { ...HERE, ...room };
  mkdirSync(dir, { recursive: true });
  const end = Date.now() + maxMs;
  for (let said = false; Date.now() < end;) {
    const open = others(dir);
    if (!open.length || (!alone() && !isTight(free() - open.filter((ms) => ms < YOUNG_MS).length * COMING, total))) break;
    if (!said) { said = true; waiting(); }
    await new Promise((r) => setTimeout(r, pollMs));
  }
  const mine = join(dir, `${process.pid}-${next++}`);
  const since = String(Date.now());
  writeFileSync(mine, since);
  const touch = setInterval(() => { try { utimesSync(mine, new Date(), new Date()); } catch { try { writeFileSync(mine, since); } catch { /* The next one. */ } } }, TOUCH_MS);
  touch.unref();
  return () => { clearInterval(touch); rmSync(mine, { force: true }); };
}
