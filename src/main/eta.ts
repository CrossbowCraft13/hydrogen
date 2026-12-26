import type { Piece, Video } from '../shared/types';
import type { Db } from './db';

// How long the rest of a video takes. Every step and every piece of earlier videos is timed, and what is left of this
// one is played through with those times: who can work at once, and who has to wait for whom.

const MIN = 60_000;
/** First guesses, for a video of one minute and a scene of eight seconds. One's own videos replace them quickly. */
const GUESS: Record<string, number> = {
  plan: 9 * MIN, voice: 4 * MIN, model: 18 * MIN, 'scene:blender': 26 * MIN, 'scene:effectcraft': 17 * MIN, 'scene:anicraft': 20 * MIN, sound: 14 * MIN, thumbnail: 10 * MIN,
  join: 12 * MIN, solo: 100 * MIN, revise: 18 * MIN, inspect: 6 * MIN, title: 1.5 * MIN, upload: 2 * MIN,
  /** Not a time: how much longer the team takes than its pieces, because some go back. */
  slack: 1.15,
};
const KEEP = 10;
/** So much of a piece's time is needed again when it is sent back. */
const AGAIN = .4;

type Times = Record<string, number[]>;
/** Something that is timed, in milliseconds of work on this video. `part` was not seen from its start, so nothing is learned from it. */
interface Mark { from: number; ms: number; open: boolean; part?: boolean; told?: boolean }
type Marks = Record<string, Mark>;
type StepKey = 'plan' | 'crew' | 'join' | 'solo' | 'revise' | 'inspect' | 'title' | 'upload' | 'change' | 'over';

const middle = (n: number[]) => { const s = [...n].sort((a, b) => a - b); return (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2; };
const within = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n));
const isOver = (p: Piece) => p.state === 'done' || p.state === 'missing' || p.state === 'ready';

/** Which step's clock is running. */
function stepNow(v: Video): StepKey {
  if (['scheduled', 'published', 'finished', 'failed', 'discarded'].includes(v.status)) return 'over';
  if (v.status === 'describing') return 'title';
  if (v.status === 'publishing' || v.status === 'awaiting_approval') return 'upload';
  const m = v.making;
  if (v.feedback) return 'change';
  if (!m || m.step === 'done') return 'solo';
  return m.step === 'scenes' ? 'crew' : m.step === 'assemble' ? (m.pieces?.length ? 'join' : 'solo') : m.step;
}
const keyOf = (p: Pick<Piece, 'role' | 'app'>) => (p.role === 'scene' ? `scene:${p.app ?? 'blender'}` : p.role);
/** Longer videos and scenes take longer, but not in proportion. */
function sizeOf(key: string, v: Video, p?: Pick<Piece, 'seconds'>): number {
  const minutes = Math.max(10, v.brief.targetSeconds) / 60;
  if (key.startsWith('scene')) return (Math.max(1, p?.seconds ?? 8) / 8) ** .6;
  if (key === 'solo') return minutes ** .7;
  if (key === 'upload') return within(minutes, .3, 20);
  return ['voice', 'sound', 'join', 'revise'].includes(key) ? minutes ** .5 : 1;
}

/** A first guess at how long one piece takes, or the whole video with one Claude. For telling when something takes much too long. */
export const guessFor = (v: Video, p?: Piece) => { const key = p ? keyOf(p) : 'solo'; return GUESS[key] * sizeOf(key, v, p); };

/** What is left of something that usually takes `usual` and has already run for `ran`. The longer it is overdue, the longer it is likely to go on. */
export const rest = (usual: number, ran: number) => Math.max(usual - ran, ran * .2, usual * .08);

/** Plays the open pieces through, the way the maker hands them out. Returns the time until the last one is done. */
export function playThrough(pieces: Piece[], team: number, needed: (p: Piece) => number): number {
  const ORDER: Piece['role'][] = ['voice', 'model', 'scene', 'sound', 'thumbnail'];
  const over = new Set(pieces.filter(isOver).map((p) => p.id));
  const open = pieces.filter((p) => !over.has(p.id)).sort((a, b) => ORDER.indexOf(a.role) - ORDER.indexOf(b.role) || b.seconds - a.seconds);
  let running = open.filter((p) => p.state === 'working').map((p) => ({ id: p.id, end: needed(p) }));
  let waiting = open.filter((p) => p.state !== 'working');
  let now = 0;
  while (running.length || waiting.length) {
    const free = waiting.filter((p) => p.needs.every((n) => over.has(n) || !pieces.some((x) => x.id === n))).slice(0, Math.max(0, team - running.length));
    running.push(...free.map((p) => ({ id: p.id, end: now + needed(p) })));
    waiting = waiting.filter((p) => !free.includes(p));
    if (!running.length) break; // Pieces that wait for each other. The maker would stop here too.
    now = Math.min(...running.map((r) => r.end));
    for (const r of running) if (r.end <= now) over.add(r.id);
    running = running.filter((r) => r.end > now);
  }
  return now;
}

export class Eta {
  /** `shared` holds the times of all channels, because they run on the same computer. */
  constructor(private readonly db: Db, private readonly shared: Db = db) {}

  private times(): Times { return this.shared.get<Times>('times') ?? {}; }

  private learn(key: string, value: number, size: number) {
    const all = this.times();
    all[key] = [...(all[key] ?? []), value / size].slice(-KEEP);
    this.shared.set('times', all);
  }

  /** How many earlier videos the estimate knows. */
  known(): number { return this.shared.get<number>('times:videos') ?? 0; }

  /** What each thing usually takes. Where nothing was timed yet, the guess is corrected by how far off the other guesses were. */
  private usual(v: Video): (key: string, p?: Pick<Piece, 'seconds'>) => number {
    const all = this.times();
    const off = Object.entries(all).filter(([k, n]) => k !== 'slack' && GUESS[k] && n.length).map(([k, n]) => middle(n) / GUESS[k]);
    // From before 1.4, when only whole videos were timed.
    const whole = this.db.get<number>(`usual:video:${v.format}`);
    const guessed = GUESS.solo + GUESS.revise + GUESS.inspect + GUESS.title + GUESS.upload;
    const pace = within(off.length ? middle(off) : whole ? (whole * 60 ** .7) / guessed : 1, .1, 10);
    return (key, p) => {
      const mine = all[key] ?? [];
      const guess = GUESS[key] * (key === 'slack' ? 1 : pace);
      return (mine.length ? (middle(mine) * mine.length + guess * .5) / (mine.length + .5) : guess) * sizeOf(key, v, p);
    };
  }

  /** Follows the clocks of one video. Call it whenever something may have changed. */
  follow(v: Video, spent: number) {
    const id = `marks:${v.id}`;
    const saved = this.db.get<Marks>(id);
    const marks: Marks = saved ?? {};
    const late = !saved && spent > 2 * MIN;
    const before = JSON.stringify(marks);
    const open = (key: string) => { const m = marks[key]; if (m?.open) return; marks[key] = m ? { ...m, open: true, from: spent } : { from: spent, ms: 0, open: true, ...(late ? { part: true } : {}) }; };
    const close = (key: string) => { const m = marks[key]; if (m?.open) { m.open = false; m.ms += spent - m.from; } };
    const tell = (key: string, as: string, size: number) => {
      const m = marks[key];
      if (!m || m.told || m.open) return;
      m.told = true;
      if (!m.part && m.ms > 3000) this.learn(as, m.ms, size);
    };

    const step = stepNow(v);
    let ended = false;
    for (const key of Object.keys(marks)) if (!key.startsWith('p:') && key !== step && marks[key].open) {
      if (step === 'over' && !['scheduled', 'published'].includes(v.status)) { close(key); continue; } // Given up.
      close(key);
      if (key === 'crew') ended = true;
      else if (key !== 'change') tell(key, key, sizeOf(key, v));
      if (key === 'title') this.shared.set('times:videos', this.known() + 1);
    }
    if (v.status !== 'awaiting_approval' && step !== 'over') open(step);
    for (const p of v.making?.pieces ?? []) {
      const key = `p:${p.id}`;
      // Pieces that come back during the revision belong to the revision.
      if (p.state === 'working' && step === 'crew') open(key); else close(key);
      if (p.state === 'done' && ['crew', 'join'].includes(step)) tell(key, keyOf(p), sizeOf(keyOf(p), v, p));
    }
    // How much longer it took than its pieces alone would have.
    const pieces = v.making?.pieces ?? [];
    if (ended && !marks.crew.part && pieces.length && pieces.every((p) => marks[`p:${p.id}`]?.ms)) {
      const alone = playThrough(pieces.map((p) => ({ ...p, state: 'waiting' as const })), Math.max(1, v.making!.size ?? 3), (p) => marks[`p:${p.id}`].ms);
      if (alone > MIN) this.learn('slack', within(marks.crew.ms / alone, 1, 2.5), 1);
    }
    if (JSON.stringify(marks) !== before) this.db.set(id, marks);
  }

  /** How much slower or faster this video goes than usual, by what is done of it. Little work says little. */
  private pace(v: Video, marks: Marks, usual: ReturnType<Eta['usual']>): number {
    let [ran, planned] = [0, 0];
    for (const p of v.making?.pieces ?? []) { const m = marks[`p:${p.id}`]; if (m && !m.part && !m.open && p.state === 'done') { ran += m.ms; planned += usual(keyOf(p), p); } }
    for (const k of ['plan', 'join', 'solo'] as const) { const m = marks[k]; if (m && !m.part && !m.open && m.ms > 3000) { ran += m.ms; planned += usual(k); } }
    const calm = 30 * MIN;
    return within((ran + calm) / (planned + calm), .4, 3);
  }

  private crew(v: Video, marks: Marks, spent: number, pace: number): number {
    const usual = this.usual(v);
    const m = v.making;
    const seconds = v.brief.targetSeconds;
    const scenes = Math.round(within(seconds / 9, 2, 10));
    const piece = (id: string, role: Piece['role'], s = 0, needs: string[] = []): Piece => ({ id, role, name: id, task: '', seconds: s, needs, state: 'waiting', sessionId: null, via: null });
    // Before the plan is there, a usual team is assumed.
    const pieces = m?.pieces?.length ? m.pieces : [
      piece('voice', 'voice'), piece('model', 'model'), ...Array.from({ length: scenes }, (_, n) => piece(`scene-${n}`, 'scene', seconds / scenes, n % 2 ? ['model'] : [])),
      piece('sound', 'sound', 0, ['voice']), ...(v.format === 'video' ? [piece('thumbnail', 'thumbnail', 0, ['model'])] : []),
    ];
    return playThrough(pieces, Math.max(1, m?.size ?? 3), (p) => {
      const mark = marks[`p:${p.id}`];
      const all = usual(keyOf(p), p) * pace * (p.returned ? AGAIN : 1);
      return p.state === 'working' ? rest(all, mark?.open ? spent - mark.from : 0) : all;
    });
  }

  /** Milliseconds of work left until the video is uploaded. */
  left(v: Video, spent: number): number {
    const marks = this.db.get<Marks>(`marks:${v.id}`) ?? {};
    const usual = this.usual(v);
    const pace = this.pace(v, marks, usual);
    const now = stepNow(v);
    const alone = v.making?.size === 1 || (now === 'solo');
    const way: StepKey[] = now === 'change' ? ['change', 'title', 'upload'] : [...(alone ? ['solo' as const] : ['plan' as const, 'crew' as const, 'join' as const]), ...(v.making && !v.making.team && v.making.step !== 'plan' ? [] : ['revise' as const, 'inspect' as const]), 'title', 'upload'];
    const from = Math.max(0, way.indexOf(now));
    return way.slice(from).reduce((sum, key, n) => {
      if (key === 'upload' && v.order) return sum; // It stays on this computer.
      if (key === 'crew') return sum + this.crew(v, marks, spent, pace) * usual('slack');
      const all = (key === 'change' ? usual('revise') : usual(key)) * (key === 'title' || key === 'upload' ? 1 : pace);
      const mark = marks[key];
      return sum + (n === 0 && mark?.open ? rest(all, spent - mark.from + mark.ms) : all);
    }, 0);
  }

  /** Once: reads the times of earlier videos out of their activity, so that the first estimate already knows them. */
  lookBack() {
    if (this.db.get('times:read')) return;
    this.db.set('times:read', true);
    for (const v of this.db.videos('awaiting_approval', 'scheduled', 'published').slice(-KEEP)) {
      const spent = this.db.get<number>(`spent:${v.id}`);
      if (!spent || spent < MIN || this.db.get(`marks:${v.id}`)) continue;
      const lines = this.db.activityOf(v.id);
      const at = (r: RegExp) => lines.find((l) => r.test(l.text))?.at;
      const [begun, handed, revised, inspected, done, titled] = [/^Planned "/, /^Supervisor: Handed out/, /^Revised the video/, /^(Inspected|Sent it back once)/, /^Finished the video/, /^Titled it/].map(at);
      if (!begun || !done || !titled) continue;
      // Pauses and limits are in these times, but not in the time that was worked.
      const share = Math.min(1, spent / Math.max(1, titled - begun));
      const over = (keys: string[], from: number | undefined, to: number | undefined) => {
        if (!from || !to || to <= from) return;
        const all = keys.reduce((n, k) => n + GUESS[k], 0);
        for (const k of keys) this.learn(k, ((to - from) * share * GUESS[k]) / all, sizeOf(k, v));
      };
      const pieces = handed ? v.making?.pieces ?? [] : [];
      if (pieces.length) {
        over(['plan'], begun, handed);
        let last = handed!;
        for (const p of pieces) {
          const own = lines.filter((l) => l.at <= (revised ?? done) && l.text.startsWith(`${p.name}: `));
          const end = own.find((l) => /: Finished( the scene)?$/.test(l.text));
          if (!end || own[0] === end) continue;
          this.learn(keyOf(p), (end.at - own[0].at) * share, sizeOf(keyOf(p), v, p));
          last = Math.max(last, end.at);
        }
        over(revised ? ['join', 'revise'] : ['join'], last, revised ?? done);
      } else over(revised ? ['solo', 'revise'] : ['solo'], begun, revised ?? done);
      over(['inspect'], revised, inspected && Math.max(inspected, done));
      over(['title'], done, titled);
      this.shared.set('times:videos', this.known() + 1);
    }
  }
}
