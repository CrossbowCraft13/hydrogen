import type { EngineStatus, Mode, StepId, Video, VideoProgress, VideoStep } from '../shared/types';
import { readNotes, type StudioNotes } from './studio/notes';
import type { Db } from './db';

const FPS = 30;
const STEPS: { id: StepId; name: string; who: VideoStep['who']; weight: number }[] = [
  { id: 'idea', name: 'Idea', who: 'hermes', weight: 5 }, { id: 'scenes', name: 'Scenes', who: 'claude', weight: 12 }, { id: 'animation', name: 'Animation', who: 'claude', weight: 43 },
  { id: 'sound', name: 'Sound', who: 'claude', weight: 10 }, { id: 'edit', name: 'Edit', who: 'claude', weight: 15 }, { id: 'title', name: 'Title', who: 'hermes', weight: 5 },
  { id: 'approval', name: 'Approval', who: 'you', weight: 0 }, { id: 'upload', name: 'Upload', who: 'hydrogen', weight: 10 },
];
const MAKING: StepId[] = ['scenes', 'animation', 'sound', 'edit'];
/** Which step the video is at, by its saved state. */
const REACHED: Partial<Record<Video['status'], number>> = { planned: 1, producing: 1, describing: 5, awaiting_approval: 6, publishing: 7 };

type Line = { at: number; text: string };
type Part = { percent: number; estimate: boolean; detail: string };

/** Which step a line of Claude's activity belongs to. */
export function stepOf(text: string, edited: boolean): StepId | null {
  if (/^(Writing|Changing) .*\.py$/.test(text)) return 'scenes';
  if (/ in Blender$/.test(text) || /^Working in (Effect|Ani|Photo|Vector|Material|Texture)Craft$/.test(text)) return 'animation';
  if (text === 'Recording narration' || text === 'Working in SoundCraft') return 'sound';
  if (/^(Editing picture|Checking the finished)/.test(text) || text === 'Working in FilmCraft') return 'edit';
  if (/^Looking at/.test(text)) return edited ? 'edit' : 'animation';
  return null;
}

/** Closes in on the end without reaching it: for steps where only the usual time or amount is known. */
const nearing = (done: number, usual: number) => 95 * (1 - Math.exp((-1.8 * done) / Math.max(usual, 1e-9)));
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** How far Claude's four steps are. Frames and encoded seconds are counted; the rest is judged from the brief's number of beats. */
export function making(v: Video, lines: Line[], notes: StudioNotes): { parts: Record<string, Part>; at: StepId; log: Map<StepId, Line[]> } {
  // After a request for a change, the steps before it are finished until Claude touches them again.
  const finished = lines.findLastIndex((l) => l.text === 'Finished the video');
  const again = finished >= 0;
  const now = lines.slice(finished + 1);
  const log = new Map<StepId, Line[]>(MAKING.map((id) => [id, []]));
  let edited = false;
  let at: StepId = again ? 'edit' : 'scenes';
  for (const l of now) {
    const id = stepOf(l.text, edited);
    if (!id) continue;
    if (id === 'edit') edited = true;
    at = id;
    log.get(id)!.push(l);
  }
  const beats = Math.max(1, v.brief.beats.length);
  const files = new Set(log.get('scenes')!.map((l) => l.text.replace(/^\w+ /, ''))).size;
  const spoken = log.get('sound')!.length;
  const cuts = log.get('edit')!.length;
  const checked = log.get('edit')!.some((l) => l.text.startsWith('Checking'));

  const parts: Record<string, Part> = {
    scenes: { percent: nearing(files, beats), estimate: true, detail: `${plural(files, 'file')} written` },
    sound: { percent: nearing(spoken, beats), estimate: true, detail: `${plural(spoken, 'line')} recorded` },
    edit: { percent: checked ? 95 : nearing(cuts, 8), estimate: true, detail: checked ? 'Checking the result' : plural(cuts, 'cut') },
  };
  const expected = Math.round(v.brief.targetSeconds * FPS);
  const frames = Object.values(notes.renders).reduce((n, r) => n + r.done, 0);
  const work = log.get('animation')!.length;
  // A few test pictures say nothing about the whole. From real renders on, the frames are the measure.
  parts.animation = !again && frames >= expected * .03
    ? { percent: Math.min(99, (frames / expected) * 100), estimate: false, detail: `${frames.toLocaleString('en-US')} of about ${plural(expected, 'frame')}` }
    : { percent: nearing(work, beats * 5), estimate: true, detail: frames ? `${plural(frames, 'test frame')} rendered` : plural(work, 'step') };
  if (notes.encoding && /final\.mp4$/.test(notes.encoding.file)) {
    const share = Math.min(1, notes.encoding.seconds / v.brief.targetSeconds);
    parts.edit = { percent: Math.max(parts.edit.percent, 40 + share * 50), estimate: true, detail: `Final video, ${Math.round(share * 100)}% written` };
  }
  for (const id of MAKING) if (!log.get(id)!.length && !(id === 'animation' && frames && !again)) parts[id] = again ? { percent: 100, estimate: false, detail: 'Kept' } : { percent: 0, estimate: false, detail: '' };
  // Claude only checks the finished video once everything before it is there.
  if (checked) for (const id of ['scenes', 'animation', 'sound']) parts[id] = { ...parts[id], percent: 100, estimate: false };
  return { parts, at, log };
}

/** Follows one channel's work. Percentages only ever go up within a video. */
export class ProgressMeter {
  private phase = '';
  private since = 0;
  private best = new Map<string, number>();

  constructor(private readonly db: Db, private readonly now: () => number = Date.now) {}

  /** How long Hermes usually takes, learned from earlier times. */
  private usual(what: string, fallback: number) { return this.db.get<number>(`usual:${what}`) ?? fallback; }

  private follow(e: EngineStatus) {
    const phase = e.phase === 'learning' ? e.text : e.phase;
    if (phase === this.phase) return;
    const took = this.now() - this.since;
    if (this.since && ['planning', 'describing'].includes(this.phase) || this.phase.startsWith('Hermes is')) {
      const key = `usual:${this.phase}`;
      // Phases that were cut off are not a measure of anything.
      if (took > 3000 && !['paused', 'waiting', 'setup'].includes(e.phase)) this.db.set(key, Math.round(((this.db.get<number>(key) ?? took) * 2 + took) / 3));
    }
    this.phase = phase;
    this.since = this.now();
  }

  private timed(fallback: number) { return nearing(this.now() - this.since, this.usual(this.phase, fallback)); }

  read(e: EngineStatus, mode: Mode): VideoProgress | null {
    this.follow(e);
    if (e.phase === 'learning') {
      const text = /animation/.test(e.text) ? 'Reviewing the animation' : 'Studying the results';
      const percent = Math.round(this.timed(90_000));
      return { videoId: null, title: text, percent, estimate: true, steps: [{ id: 'learn', name: 'Learn', who: 'hermes', state: 'active', percent, estimate: true, detail: text, log: [] }] };
    }
    const v = this.db.videos('planned', 'producing', 'describing', 'publishing')[0] ?? this.db.videos('awaiting_approval')[0] ?? null;
    if (!v && e.phase !== 'planning') return null;
    const reached = v ? REACHED[v.status] ?? 0 : 0;
    const lines = v ? this.db.activityOf(v.id) : [];
    const made = v?.status === 'producing' || v?.status === 'planned' ? making(v, lines, readNotes(v.dir)) : null;
    const round = `${v?.id ?? 'plan'}:${lines.filter((l) => l.text === 'Finished the video').length}`;
    const working = ['planning', 'producing', 'describing', 'publishing'].includes(e.phase);

    const steps = STEPS.filter((s) => s.id !== 'approval' || mode === 'manual' || v?.status === 'awaiting_approval').map((s): VideoStep => {
      const place = STEPS.indexOf(s);
      const base = { id: s.id, name: s.name, who: s.who, log: made?.log.get(s.id)?.slice(-8).reverse() ?? lines.filter((l) => stepLines(s.id, l)).slice(-8).reverse() };
      const making = MAKING.includes(s.id);
      if (making && made && reached === 1) {
        const p = made.parts[s.id];
        const active = made.at === s.id && e.phase === 'producing';
        return { ...base, state: active ? 'active' : p.percent >= 100 ? 'done' : 'waiting', ...p, percent: this.up(`${round}:${s.id}`, p.percent) };
      }
      if (place < reached) return { ...base, state: 'done', percent: 100, estimate: false, detail: '' };
      if (place > reached) return { ...base, state: 'waiting', percent: 0, estimate: false, detail: '' };
      const p = this.current(s.id, e);
      return { ...base, state: working || s.id === 'approval' ? 'active' : 'waiting', ...p, percent: this.up(`${round}:${s.id}`, p.percent) };
    });
    const weight = (s: VideoStep) => STEPS.find((x) => x.id === s.id)!.weight;
    const all = steps.reduce((n, s) => n + weight(s), 0);
    return {
      videoId: v?.id ?? null, title: v?.title ?? 'Choosing an idea', steps, estimate: steps.some((s) => s.estimate) || reached < 7,
      percent: Math.min(99, Math.round(steps.reduce((n, s) => n + (weight(s) * s.percent) / all, 0))),
    };
  }

  private current(id: StepId, e: EngineStatus): Part {
    if (id === 'idea') return { percent: e.phase === 'planning' ? this.timed(60_000) : 0, estimate: true, detail: 'Hermes is comparing ideas' };
    if (id === 'title') return { percent: e.phase === 'describing' ? this.timed(75_000) : 0, estimate: true, detail: 'Hermes is watching and writing' };
    if (id === 'approval') return { percent: 0, estimate: false, detail: 'Waiting for you' };
    const m = /(\d+)%/.exec(e.phase === 'publishing' ? e.text : '');
    return { percent: m ? Number(m[1]) : 0, estimate: false, detail: 'Sending the file to YouTube' };
  }

  private up(key: string, percent: number): number {
    const p = Math.max(this.best.get(key) ?? 0, Math.round(percent));
    this.best.set(key, p);
    return p;
  }
}

function stepLines(id: StepId, l: Line): boolean {
  if (id === 'idea') return l.text.startsWith('Planned ');
  if (id === 'title') return l.text.startsWith('Titled it ');
  if (id === 'upload') return /^(Uploaded|Published|The thumbnail)/.test(l.text);
  return stepOf(l.text, false) === id;
}
