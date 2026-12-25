import { readFileSync, writeFileSync } from 'node:fs';
import type { Gear } from '../shared/types';

/** What is going on at the computer right now. */
export interface Scene {
  /** The window is minimized, or closed to the tray. */
  hidden: boolean;
  /** Another app fills the screen that Hydrogen's window is on. */
  covered: boolean;
  /** Seconds since the mouse, the keyboard or a controller was used. */
  idle: number;
  locked: boolean;
  /** Some program asks Windows to keep the screen on, as films and most games do. */
  watching: boolean;
}

const MIN = 60;
const AWAY = 5 * MIN;
/** Longer than a film. By then nobody is watching, even if a game that was left open still keeps the screen on. */
const SURELY_AWAY = 180 * MIN;

export function gearFor(on: boolean, s: Scene): Gear {
  if (!on) return 'normal';
  if (s.locked || s.idle >= SURELY_AWAY || (s.idle >= AWAY && !s.watching)) return 'full';
  return s.hidden || s.covered ? 'low' : 'normal';
}

/** How fast time limits run. In the low gear the same work takes several times as long, and must not fail for it. */
export const paceOf = (g: Gear) => (g === 'low' ? .2 : 1);

/** The gear as other processes see it. Without a file, nothing is held back and nothing is pushed. */
export function readGear(file: string | undefined): Gear {
  if (!file) return 'normal';
  try { const g = readFileSync(file, 'utf8').trim(); return g === 'low' || g === 'full' ? g : 'normal'; } catch { return 'normal'; }
}

/** What Windows does for the programs that Hydrogen starts, and for everything those start. */
export interface Limiter {
  /** Takes a program in that has just been started. */
  add: (pid: number) => void;
  /** Applies to what is running already, too. Called again now and then for programs that came later. */
  apply: (gear: Gear) => void;
}

export interface GearDeps {
  /** Blender and the studio tools read the gear here while they work. */
  file: string;
  on: () => boolean;
  scene: () => Scene;
  limiter: () => Limiter | null;
  changed: (gear: Gear) => void;
}

/** Power priority: decides how much of the computer Hydrogen takes, and passes it on. */
export class Gears {
  now: Gear = 'normal';

  constructor(private readonly d: GearDeps) { writeFileSync(d.file, this.now); }

  /** Called every few seconds, and at once when the window changes. */
  tick() {
    const gear = gearFor(this.d.on(), this.d.scene());
    const other = gear !== this.now;
    if (other) { this.now = gear; writeFileSync(this.d.file, gear); }
    this.d.limiter()?.apply(gear);
    if (other) this.d.changed(gear);
  }
}
