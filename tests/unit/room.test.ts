import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { run } from '../../src/main/proc';
import { isTight, makeRoom } from '../../src/main/studio/room';

const GB = 1024 ** 3;
let dir: string;
let free: number;
let waits: number;
const room = (maxMs = 60_000) => makeRoom(maxMs, () => { waits++; }, { dir, free: () => free, total: 32 * GB, pollMs: 5 });
/** Blenders that have been open for a while show in the free memory already. */
const grown = () => { for (const f of readdirSync(dir)) writeFileSync(join(dir, f), '1'); };
const soon = () => new Promise((r) => setTimeout(r, 60));

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'hydrogen-room-')); free = 20 * GB; waits = 0; });

describe('room for one more Blender', () => {
  it('keeps a quarter of the memory free', () => {
    expect([isTight(9 * GB, 32 * GB), isTight(7 * GB, 32 * GB)]).toEqual([false, true]);
  });

  it('waits while memory is short, and goes on when another Blender has ended', async () => {
    const first = await room();
    grown();
    free = 5 * GB;
    let started = false;
    const second = room().then((leave) => { started = true; return leave; });
    await soon();
    expect([started, waits]).toEqual([false, 1]);
    first();
    (await second)();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('goes on when memory comes back', async () => {
    await room();
    grown();
    free = 5 * GB;
    const second = room();
    await soon();
    free = 15 * GB;
    await second;
    expect(readdirSync(dir)).toHaveLength(2);
  });

  it('never holds up the only one, and counts those that have only just started', async () => {
    free = 1 * GB;
    await room();
    free = 11 * GB; // The first still grows by two, so nine would be left: enough. With a third it would not be.
    await room();
    expect(waits).toBe(0);
    await room(30); // Nothing can block for good.
    expect(waits).toBe(1);
  });

  it('forgets a Blender whose process is gone', async () => {
    writeFileSync(join(dir, `${spawnSync(process.execPath, ['-e', '']).pid}-0`), '');
    free = 1 * GB;
    await room();
    expect(waits).toBe(0);
    expect(readdirSync(dir)).toHaveLength(1);
  });

  it('forgets one that was cut off, although another program has its number now', async () => {
    const file = join(dir, `${process.pid}-old`);
    writeFileSync(file, '1');
    utimesSync(file, 1, 1);
    free = 1 * GB;
    await room();
    expect(waits).toBe(0);
    expect(readdirSync(dir)).toHaveLength(1);
  });
});

it('everything Hydrogen runs lets the owner go first, and so does what that starts', async () => {
  const inner = "process.stdout.write(String(require('os').getPriority()))";
  const r = await run(process.execPath, ['-e', `setTimeout(() => process.stdout.write(require('os').getPriority() + ' ' + require('child_process').execFileSync(process.execPath, ['-e', ${JSON.stringify(inner)}])), 300)`]);
  expect(r.stdout).toBe('10 10');
});
