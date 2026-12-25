import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { gearFor, Gears, paceOf, readGear, type Scene } from '../../src/main/gear';
import { govern, run } from '../../src/main/proc';
import { makeRoom } from '../../src/main/studio/room';
import { processors } from '../../src/main/windows';

const scene = (s: Partial<Scene> = {}): Scene => ({ hidden: false, covered: false, idle: 0, locked: false, watching: false, ...s });
const MIN = 60;

describe('power priority', () => {
  it('is low only while Hydrogen is minimized or behind a fullscreen app', () => {
    expect(gearFor(true, scene({ hidden: true }))).toBe('low');
    expect(gearFor(true, scene({ covered: true }))).toBe('low');
    expect(gearFor(true, scene({ idle: 4 * MIN }))).toBe('normal'); // The owner clicked into another app.
  });

  it('is full while nobody is there, wherever the window is', () => {
    for (const s of [{}, { hidden: true }, { covered: true }]) expect(gearFor(true, scene({ ...s, idle: 5 * MIN }))).toBe('full');
    expect(gearFor(true, scene({ hidden: true, locked: true }))).toBe('full');
  });

  it('takes a film for someone who is there, but not for a whole night', () => {
    expect(gearFor(true, scene({ covered: true, watching: true, idle: 100 * MIN }))).toBe('low');
    expect(gearFor(true, scene({ watching: true, idle: 100 * MIN }))).toBe('normal');
    expect(gearFor(true, scene({ covered: true, watching: true, idle: 180 * MIN }))).toBe('full');
  });

  it('does nothing when it is off', () => {
    for (const s of [{ hidden: true }, { idle: 999 * MIN }, { locked: true }]) expect(gearFor(false, scene(s))).toBe('normal');
  });

  it('tells the other processes, and applies again to programs that came later', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'hydrogen-gear-')), 'gear');
    let now = scene();
    const applied: string[] = [], changes: string[] = [];
    const g = new Gears({ file, on: () => true, scene: () => now, limiter: () => ({ add: () => {}, apply: (x) => applied.push(x) }), changed: (x) => changes.push(x) });
    expect(readFileSync(file, 'utf8')).toBe('normal');
    g.tick();
    now = scene({ hidden: true });
    g.tick();
    expect(readGear(file)).toBe('low');
    g.tick();
    now = scene();
    g.tick();
    expect(readGear(file)).toBe('normal');
    expect(applied).toEqual(['normal', 'low', 'low', 'normal']);
    expect(changes).toEqual(['low', 'normal']);
    expect([readGear(undefined), readGear(`${file}-gone`)]).toEqual(['normal', 'normal']);
  });

  it('leaves the first processors to the owner', () => {
    const bits = (n: number, gear: 'low' | 'normal' | 'full') => processors((1n << BigInt(n)) - 1n, gear).toString(2);
    expect(bits(16, 'low')).toBe('1111000000000000');
    expect(bits(16, 'normal')).toBe('1111111111111100');
    expect(bits(16, 'full')).toBe('1'.repeat(16));
    expect(['low', 'normal', 'full'].map((g) => bits(2, g as 'low'))).toEqual(['10', '11', '11']);
    expect(processors(0b10110110n, 'low')).toBe(0b10000000n); // Some can be missing.
  });
});

describe('time limits', () => {
  afterEach(() => govern({ pace: () => 1 }));
  const nap = (ms: number, timeoutMs: number) => run(process.execPath, ['-e', `setTimeout(() => {}, ${ms})`], { timeoutMs });

  it('run slower in the low gear', async () => {
    govern({ pace: () => paceOf('low') });
    expect((await nap(1500, 800)).timedOut).toBe(false);
  });

  it('still end a program that hangs', async () => {
    const from = Date.now();
    expect((await nap(60_000, 800)).timedOut).toBe(true);
    expect(Date.now() - from).toBeLessThan(5000);
  });
});

it('opens one Blender at a time in the low gear, however much memory is free', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hydrogen-room-'));
  let low = true;
  const room = () => makeRoom(60_000, () => {}, { dir, free: () => 30, total: 32, pollMs: 5, alone: () => low });
  await room();
  let started = false;
  const second = room().then(() => { started = true; });
  await new Promise((r) => setTimeout(r, 80));
  expect(started).toBe(false);
  low = false;
  await second;
});
