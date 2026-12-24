import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Db } from '../../src/main/db';
import { Eta, playThrough, rest } from '../../src/main/eta';
import { ProgressMeter } from '../../src/main/progress';
import type { EngineStatus, Piece, Role, Video } from '../../src/shared/types';

const MIN = 60_000;
const file = () => join(mkdtempSync(join(tmpdir(), 'hydrogen-eta-')), 'a.db');
const piece = (id: string, role: Role, more: Partial<Piece> = {}): Piece => ({ id, role, name: id, task: '', seconds: role === 'scene' ? 8 : 0, needs: [], state: 'waiting', sessionId: null, via: null, ...more });
const video = (id: string, pieces: Piece[] = [], o: Partial<Video> = {}): Video => ({
  id, status: 'planned', format: 'video', title: id, dir: tmpdir(), sessionId: null, feedback: null, youtubeId: null, uploadUrl: null, publishAt: null, publishedAt: null, details: null, critique: null,
  brief: { title: id, format: 'video', hook: '', premise: '', beats: ['a', 'b'], style: '', targetSeconds: 60, whyItShouldWork: '' }, reviewed: [], attempts: 0, error: null, createdAt: 1, updatedAt: 1,
  making: { step: 'plan', pieces, inspection: null }, ...o,
});

/** Makes one video on an imaginary computer, in steps of half a minute. Returns what the meter said, and how long it really still took. */
function make(db: Db, clock: { t: number }, meter: ProgressMeter, id: string, luck: () => number, slow: number) {
  const took = (minutes: number) => minutes * MIN * slow * luck();
  const v = video(id);
  const m = v.making!;
  const said: { at: number; left: number }[] = [];
  const read = (phase: EngineStatus['phase'] = 'producing') => { db.saveVideo(v); const p = meter.read({ phase, text: '', until: null }, 'auto')!; if (p.left !== null) said.push({ at: clock.t, left: p.left }); };
  const pass = (ms: number, phase?: EngineStatus['phase']) => { for (let i = 0; i < ms; i += MIN / 2) { clock.t += MIN / 2; read(phase); } };
  const start = clock.t;
  v.status = 'producing'; m.team = true; m.size = 3;
  pass(took(6));
  m.pieces = [piece('voice', 'voice'), piece('fish', 'model'), ...[0, 1, 2, 3, 4, 5].map((n) => piece(`s${n}`, 'scene', { needs: n % 2 ? ['fish'] : [], app: n % 3 ? 'blender' : 'effectcraft' })), piece('sound', 'sound', { needs: ['voice'] }), piece('thumbnail', 'thumbnail', { needs: ['fish'] })];
  m.step = 'scenes';
  read();
  const usual: Record<string, number> = { voice: 3, model: 25, scene: 22, sound: 16, thumbnail: 8 };
  const end = new Map<string, number>();
  while (m.pieces.some((p) => p.state !== 'done')) {
    for (const p of m.pieces) if (p.state === 'working' && end.get(p.id)! <= clock.t) p.state = 'done';
    for (const p of m.pieces) if (p.state === 'waiting' && m.pieces.filter((x) => x.state === 'working').length < 3 && p.needs.every((n) => m.pieces.find((x) => x.id === n)!.state === 'done')) { p.state = 'working'; end.set(p.id, clock.t + took(usual[p.role])); }
    pass(MIN / 2);
  }
  m.step = 'assemble'; pass(took(9));
  m.step = 'revise'; pass(took(15));
  m.step = 'inspect'; pass(took(4));
  m.step = 'done'; v.status = 'describing'; pass(took(1), 'describing');
  v.status = 'publishing'; pass(took(5), 'publishing');
  v.status = 'published'; db.saveVideo(v); meter.read({ phase: 'idle', text: '', until: null }, 'auto');
  const real = clock.t - start;
  /** How far off it was on average, as a share of the whole video, over the first four fifths. */
  const off = said.filter((x) => x.at < start + real * .8).map((x) => Math.abs(x.left - (clock.t - x.at)) / real);
  return { real, off: off.reduce((a, b) => a + b, 0) / off.length };
}

describe('the time left', () => {
  it('gets close after a few videos, on a computer that is nothing like the first guess', () => {
    let seed = 7;
    const luck = () => { seed = (seed * 16807) % 2147483647; return .7 + .6 * (seed / 2147483647); };
    for (const slow of [.4, 1, 3]) {
      const clock = { t: 1e9 };
      const db = new Db(file(), () => clock.t);
      const meter = new ProgressMeter(db, () => clock.t);
      const all = Array.from({ length: 6 }, (_, n) => make(db, clock, meter, `v${n}`, luck, slow));
      const later = all.slice(2).reduce((n, x) => n + x.off, 0) / 4;
      expect(later).toBeLessThan(.08);
      if (slow !== 1) expect(later).toBeLessThan(all[0].off);
      expect(new Eta(db).known()).toBe(6);
      expect(db.get<Record<string, number[]>>('times')!.upload).toHaveLength(6);
    }
  });

  it('plays the pieces through: who waits for whom, and how many work at once', () => {
    const list = [piece('voice', 'voice'), piece('a', 'scene', { needs: ['fish'] }), piece('b', 'scene'), piece('fish', 'model'), piece('sound', 'sound', { needs: ['voice'] })];
    const ten = () => 10;
    expect(playThrough(list, 8, ten)).toBe(20);
    expect(playThrough(list, 1, ten)).toBe(50);
    expect(playThrough(list, 2, ten)).toBe(30);
    expect(playThrough(list.map((p) => ({ ...p, state: 'done' as const })), 2, ten)).toBe(0);
    expect(playThrough([piece('x', 'scene', { needs: ['y'] }), piece('y', 'scene', { needs: ['x'] })], 2, ten)).toBe(0);
  });

  it('expects something that is overdue to go on for a while', () => {
    expect(rest(100, 0)).toBe(100);
    expect(rest(100, 60)).toBe(40);
    expect(rest(100, 200)).toBe(40);
  });

  it('does not count pauses, and learns nothing from a video it did not see from the start', () => {
    const clock = { t: 1e9 };
    const db = new Db(file(), () => clock.t);
    db.set('spent:v1', 50 * MIN);
    const v = video('v1', [], { status: 'producing', making: { step: 'revise', team: true, pieces: [], inspection: null } });
    db.saveVideo(v);
    const meter = new ProgressMeter(db, () => clock.t);
    const read = (phase: EngineStatus['phase']) => meter.read({ phase, text: '', until: null }, 'auto')!;
    expect(read('producing')).toMatchObject({ spent: 50 * MIN, running: true });
    for (let i = 0; i < 10; i++) { clock.t += MIN; read('producing'); }
    const p = read('paused');
    expect(p).toMatchObject({ spent: 60 * MIN, running: false });
    clock.t += 600 * MIN;
    expect(read('paused')).toMatchObject({ spent: 60 * MIN, left: p.left });
    v.making!.step = 'inspect'; db.saveVideo(v); read('producing');
    expect(db.get<Record<string, number[]>>('times')?.revise).toBeUndefined();
  });

  it('knows videos from before by their activity', () => {
    let t = 0;
    const db = new Db(file(), () => t);
    const v = video('old', [piece('fish', 'model', { name: 'Glass fish', state: 'done' }), piece('s', 'scene', { name: 'Deep water', state: 'done' })], { status: 'published' });
    db.saveVideo(v);
    db.set('spent:old', 100 * MIN);
    const at = (minutes: number, text: string) => { t = 1e9 + minutes * MIN; db.addActivity('claude', text, 'old'); };
    // Half of these 200 minutes was a pause.
    at(0, 'Planned "Old"'); at(20, 'Supervisor: Handed out 2 pieces of work'); at(20, 'Glass fish: Writing fish.py'); at(60, 'Glass fish: Finished'); at(60, 'Deep water: Writing a.py'); at(120, 'Deep water: Finished the scene');
    at(180, 'Revised the video'); at(190, 'Inspected it: Fine.'); at(190, 'Finished the video'); at(200, 'Titled it "Old"');
    const eta = new Eta(db);
    eta.lookBack(); eta.lookBack();
    const times = db.get<Record<string, number[]>>('times')!;
    expect(times.plan).toEqual([10 * MIN]);
    expect(times.model).toEqual([20 * MIN]);
    expect(times['scene:blender']).toEqual([30 * MIN]);
    expect(times.join[0] + times.revise[0]).toBeCloseTo(30 * MIN, 0);
    expect(eta.known()).toBe(1);
  });
});
