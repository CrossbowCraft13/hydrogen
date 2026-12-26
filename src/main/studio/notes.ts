import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** What the studio tools have counted so far for one video. The app reads it to show progress; Claude never sees it. */
export interface StudioNotes {
  /** Frames rendered by each Blender script, the best run of each. */
  renders: Record<string, { done: number; total: number | null }>;
  /** Seconds of picture written by the encode that is running. */
  encoding: { file: string; seconds: number } | null;
}

const place = (dir: string, part?: string) => join(dir, '.hydrogen', ...(part ? [part] : []), 'progress.json');

export function readNotes(dir: string, part?: string): StudioNotes {
  try { return { renders: {}, encoding: null, ...JSON.parse(readFileSync(place(dir, part), 'utf8')) }; } catch { return { renders: {}, encoding: null }; }
}

/** The counts of everyone who works on a video, added up. */
export function readAllNotes(dir: string, parts: string[]): StudioNotes {
  return parts.map((p) => readNotes(dir, p)).reduce((a, b) => ({ renders: { ...a.renders, ...b.renders }, encoding: a.encoding }), readNotes(dir));
}

export class Notes {
  readonly now: StudioNotes;
  private saved = 0;

  constructor(private readonly dir: string, private readonly part?: string) { this.now = { ...readNotes(dir, part), encoding: null }; }

  /** Progress is nice to have. Nothing here may ever stop a render. */
  save(force = false) {
    if (!force && Date.now() - this.saved < 1000) return;
    this.saved = Date.now();
    try { mkdirSync(dirname(place(this.dir, this.part)), { recursive: true }); writeFileSync(place(this.dir, this.part), JSON.stringify(this.now)); } catch { /* Shown a little later. */ }
  }

  /** Reads one line of ffmpeg's -progress report. */
  encoding(file: string, line: string) {
    const us = /^out_time_us=(\d+)/.exec(line);
    if (us) { this.now.encoding = { file, seconds: Number(us[1]) / 1e6 }; this.save(); }
    if (line === 'progress=end') { this.now.encoding = null; this.save(true); }
  }
}

/** Begins every answer about a program that was given up, so that the app can tell the owner. */
export const GAVE_UP = 'Gave up on';

/** What the studio tools are doing while Claude waits for them. Rendering may take long, and waiting for a turn is nobody's fault. */
export type Doing = 'working' | 'rendering' | 'waiting';
const pulse = (dir: string, part?: string) => join(dirname(place(dir, part)), 'pulse');
/** A sign of life from the tools, for whoever watches over Claude. */
export function beat(dir: string, part: string | undefined, doing: Doing) { try { mkdirSync(dirname(pulse(dir, part)), { recursive: true }); writeFileSync(pulse(dir, part), doing); } catch { /* The next one. */ } }
export function readPulse(dir: string, part?: string): { at: number; doing: Doing } | null {
  try { return { at: statSync(pulse(dir, part)).mtimeMs, doing: readFileSync(pulse(dir, part), 'utf8') as Doing }; } catch { return null; }
}

/** The frame that a line of Blender's log is about. Blender 5 begins its lines with a time and a topic, and only names finished frames. */
export const frameIn = (line: string): string | null => (/^Fra:\s*(\d+)/.exec(line) ?? /^(?:[\d:.]+\s+\w+\s*\|\s*)?(?:Video )?append frame (\d+)/i.exec(line))?.[1] ?? null;

/** Counts the frames one Blender run has started, from Blender's own log. */
export class FrameCounter {
  private readonly seen = new Set<string>();
  private total: number | null = null;

  constructor(private readonly notes: Notes, private readonly script: string) {}

  read(line: string) {
    const all = /^hydrogen_kit: .* (\d+) frames$/.exec(line);
    if (all) this.total = Number(all[1]);
    const m = frameIn(line);
    if (!m || this.seen.has(m)) return;
    this.seen.add(m);
    this.keep();
    this.notes.save();
  }

  end() { if (this.seen.size) { this.keep(); this.notes.save(true); } }

  private keep() {
    const best = this.notes.now.renders[this.script];
    if (!best || this.seen.size >= best.done) this.notes.now.renders[this.script] = { done: this.seen.size, total: this.total };
  }
}
