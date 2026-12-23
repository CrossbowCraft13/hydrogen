import type { CrewMember, EngineStatus, Mode, Piece, StepId, Video, VideoProgress, VideoStep } from '../shared/types';
import { readAllNotes, type StudioNotes } from './studio/notes';
import type { Db } from './db';

const FPS = 30;
/** `weight` is a step's part of the percentage, `time` its usual part of the hours. */
const STEPS: { id: StepId; name: string; who: VideoStep['who']; weight: number; time: number }[] = [
  { id: 'idea', name: 'Idea', who: 'hermes', weight: 4, time: 1 }, { id: 'scenes', name: 'Plan', who: 'claude', weight: 10, time: 8 }, { id: 'animation', name: 'Animation', who: 'claude', weight: 38, time: 58 },
  { id: 'sound', name: 'Sound', who: 'claude', weight: 8, time: 4 }, { id: 'edit', name: 'Edit', who: 'claude', weight: 12, time: 11 }, { id: 'revision', name: 'Revision', who: 'claude', weight: 9, time: 11 },
  { id: 'inspection', name: 'Inspection', who: 'hermes', weight: 4, time: 2 }, { id: 'title', name: 'Title', who: 'hermes', weight: 5, time: 2 },
  { id: 'approval', name: 'Approval', who: 'you', weight: 0, time: 0 }, { id: 'upload', name: 'Upload', who: 'hydrogen', weight: 10, time: 3 },
];
const MAKING: StepId[] = ['scenes', 'animation', 'sound', 'edit'];
const indexOf = (id: StepId) => STEPS.findIndex((s) => s.id === id);
/** Which step the video is at, by its saved state. The four steps of making count as one here. */
function reachedBy(v: Video): number {
  if (v.status === 'describing') return indexOf('title');
  if (v.status === 'awaiting_approval') return indexOf('approval');
  if (v.status === 'publishing') return indexOf('upload');
  return v.making?.step === 'revise' ? indexOf('revision') : v.making?.step === 'inspect' ? indexOf('inspection') : indexOf('scenes');
}

type Line = { at: number; text: string };
type Part = { percent: number; estimate: boolean; detail: string };

/** A specialist's lines start with the name of its piece. */
const plainLine = (text: string) => text.replace(/^[^:]{1,60}: (?=[A-Z])/, '');

/** Which step a line of Claude's activity belongs to. */
export function stepOf(line: string, edited: boolean): StepId | null {
  const text = plainLine(line);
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
  const team = again || !v.making?.pieces?.length ? null : v.making;
  let edited = team?.step === 'assemble';
  let at: StepId = again ? 'edit' : 'scenes';
  for (const l of now) {
    let id = stepOf(l.text, edited);
    // Only the supervisor edits the video. What the others join and mix is part of their own piece.
    if (team && id === 'edit' && !l.text.startsWith('Supervisor: ')) id = l.text.startsWith('Sound: ') ? 'sound' : 'animation';
    if (!id) continue;
    if (id === 'edit') edited = true;
    at = id;
    log.get(id)!.push(l);
  }
  const beats = Math.max(1, v.brief.beats.length);
  const files = new Set(log.get('scenes')!.map((l) => plainLine(l.text).replace(/^\w+ /, ''))).size;
  const spoken = log.get('sound')!.length;
  const cuts = log.get('edit')!.length;
  const checked = log.get('edit')!.some((l) => plainLine(l.text).startsWith('Checking'));

  if (team?.step === 'scenes') at = 'animation';
  if (team?.step === 'assemble' && at !== 'sound') at = 'edit';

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
  if (team) {
    const over = (p: Piece) => p.state === 'done' || p.state === 'missing';
    const heard = (p: Piece) => p.role === 'voice' || p.role === 'sound';
    const [sound, picture] = [team.pieces.filter(heard), team.pieces.filter((p) => !heard(p))];
    const [ready, busy] = [picture.filter(over).length, picture.filter((p) => p.state === 'working').length];
    const joined = team.step === 'assemble';
    parts.scenes = { percent: 100, estimate: false, detail: plural(team.pieces.length, 'piece') };
    parts.animation = joined ? { percent: 100, estimate: false, detail: plural(picture.length, 'piece') }
      : { percent: Math.max(parts.animation.percent, (ready / picture.length) * 99), estimate: parts.animation.estimate && ready === 0, detail: `${ready} of ${plural(picture.length, 'piece')} finished${busy ? `, ${busy} in work` : ''}` };
    if (sound.length) {
      const done = sound.filter(over).length;
      parts.sound = joined || done === sound.length ? { percent: 100, estimate: false, detail: 'Voice and music' }
        : { percent: Math.max(parts.sound.percent * .5, (done / sound.length) * 95), estimate: true, detail: parts.sound.detail || 'Voice and music' };
    }
  }
  // Claude only checks the finished video once everything before it is there.
  if (checked) for (const id of ['scenes', 'animation', 'sound']) parts[id] = { ...parts[id], percent: 100, estimate: false };
  return { parts, at, log };
}

/** Who is on the video right now and what each of them does, for the window. */
export function crewOf(v: Video, lines: Line[]): CrewMember[] {
  const pieces = v.making?.pieces ?? [];
  if (!pieces.length || v.status !== 'producing') return [];
  const last = new Map<string, string>();
  for (const l of lines) { const m = /^([^:]{1,60}): (.*)$/.exec(l.text); if (m) last.set(m[1], m[2]); }
  const text = (p: Piece) => {
    if (p.state === 'waiting') {
      const needs = pieces.filter((x) => p.needs.includes(x.id) && x.state !== 'done' && x.state !== 'missing');
      return p.returned ? 'Sent back, changes come next' : needs.length ? `Waits for ${needs.map((x) => x.name).join(' and ')}` : 'Starts soon';
    }
    if (p.state === 'ready') return p.problem ? 'Needs help' : 'With the supervisor';
    if (p.state === 'missing') return 'The supervisor makes it';
    if (p.state === 'done') return 'Finished';
    return last.get(p.name) ?? 'Reading the task';
  };
  return [
    { id: 'supervisor', role: 'supervisor', name: 'Supervisor', state: 'working', text: last.get('Supervisor') ?? 'Directing' },
    ...pieces.map((p): CrewMember => ({ id: p.id, role: p.role, name: p.name, state: p.state, text: text(p) })),
  ];
}

/** Follows one channel's work. Percentages only ever go up within a video. */
export class ProgressMeter {
  private phase = '';
  private since = 0;
  private best = new Map<string, number>();
  private last: { at: number; id: string } | null = null;
  private readonly spent = new Map<string, number>();

  constructor(private readonly db: Db, private readonly now: () => number = Date.now) {}

  /** How long Hermes usually takes, learned from earlier times. */
  private usual(what: string, fallback: number) { return this.db.get<number>(`usual:${what}`) ?? fallback; }

  private follow(e: EngineStatus) {
    // Making a video has parts of very different length, so their texts tell them apart.
    const phase = e.phase === 'learning' || /revising|inspecting|fixing/.test(e.text) ? e.text : e.phase;
    if (phase === this.phase) return;
    const took = this.now() - this.since;
    if (this.since && ['planning', 'describing'].includes(this.phase) || /^(Hermes is|Claude is (revising|fixing))/.test(this.phase)) {
      const key = `usual:${this.phase}`;
      // Phases that were cut off are not a measure of anything.
      if (took > 3000 && !['paused', 'waiting', 'setup'].includes(e.phase)) this.db.set(key, Math.round(((this.db.get<number>(key) ?? took) * 2 + took) / 3));
    }
    this.phase = phase;
    this.since = this.now();
  }

  /** Adds up how long a video has really been worked on. Pauses, limits and sleep do not count. */
  private clock(v: Video | null, working: boolean): number {
    if (!v) { this.last = null; return 0; }
    let ms = this.spent.get(v.id) ?? this.db.get<number>(`spent:${v.id}`) ?? 0;
    const now = this.now();
    if (working && this.last?.id === v.id) ms += Math.min(now - this.last.at, 5 * 60_000);
    this.last = working ? { at: now, id: v.id } : null;
    if (Math.floor(ms / 30_000) !== Math.floor((this.spent.get(v.id) ?? 0) / 30_000)) this.db.set(`spent:${v.id}`, ms);
    this.spent.set(v.id, ms);
    return ms;
  }

  /**
   * How much work is left. At first it goes by how long earlier videos took, and the further this one is,
   * the more by its own pace. null while there is nothing to go by.
   */
  private left(v: Video, done: number, spent: number): number | null {
    const key = `usual:video:${v.format}`;
    const size = (seconds: number) => Math.max(15, seconds) ** .7;
    if (['awaiting_approval', 'publishing'].includes(v.status) && !this.db.get(`timed:${v.id}`)) {
      this.db.set(`timed:${v.id}`, true);
      if (spent > 60_000) { const old = this.db.get<number>(key); const mine = spent / .9 / size(v.brief.targetSeconds); this.db.set(key, old ? (old * 2 + mine) / 3 : mine); }
    }
    const usual = this.db.get<number>(key);
    const habit = usual ? usual * size(v.brief.targetSeconds) * (1 - done) : null;
    const pace = done >= .06 && spent > 3 * 60_000 ? (spent / done) * (1 - done) : null;
    if (habit === null || pace === null) return pace ?? habit;
    return pace * done + habit * (1 - done);
  }

  private timed(fallback: number) { return nearing(this.now() - this.since, this.usual(this.phase, fallback)); }

  read(e: EngineStatus, mode: Mode): VideoProgress | null {
    this.follow(e);
    if (e.phase === 'learning') {
      const text = /rating/.test(e.text) ? 'Rating the video' : 'Studying the results';
      const percent = Math.round(this.timed(90_000));
      return { videoId: null, title: text, percent, estimate: true, left: null, crew: [], steps: [{ id: 'learn', name: 'Learn', who: 'hermes', state: 'active', percent, estimate: true, detail: text, log: [] }] };
    }
    const v = this.db.videos('planned', 'producing', 'describing', 'publishing')[0] ?? this.db.videos('awaiting_approval')[0] ?? null;
    if (!v && e.phase !== 'planning') return null;
    const reached = v ? reachedBy(v) : 0;
    const lines = v ? this.db.activityOf(v.id) : [];
    const made = v && reached === 1 ? making(v, lines, readAllNotes(v.dir, v.making?.pieces?.map((x) => x.id) ?? [])) : null;
    const round = `${v?.id ?? 'plan'}:${lines.filter((l) => l.text === 'Finished the video').length}`;
    const working = ['planning', 'producing', 'describing', 'publishing'].includes(e.phase);
    const spent = this.clock(v, working);

    const steps = STEPS.filter((s) => (v && !v.making?.team && v.making?.step !== 'plan' ? s.id !== 'revision' && s.id !== 'inspection' : true) && (s.id !== 'approval' || mode === 'manual' || v?.status === 'awaiting_approval')).map((s): VideoStep => {
      const place = STEPS.indexOf(s);
      const base = { id: s.id, name: s.name, who: s.who, log: made?.log.get(s.id)?.slice(-8).reverse() ?? lines.filter((l) => stepLines(s.id, l)).slice(-8).reverse() };
      const making = MAKING.includes(s.id);
      if (making && made && reached === 1) {
        const p = made.parts[s.id];
        const active = e.phase === 'producing' && (made.at === s.id || s.id === 'sound' && Boolean(v?.making?.pieces?.some((x) => x.state === 'working' && (x.role === 'voice' || x.role === 'sound'))));
        return { ...base, state: active ? 'active' : p.percent >= 100 ? 'done' : 'waiting', ...p, percent: this.up(`${round}:${s.id}`, p.percent) };
      }
      if (place < reached) return { ...base, state: 'done', percent: 100, estimate: false, detail: '' };
      if (place > reached) return { ...base, state: 'waiting', percent: 0, estimate: false, detail: '' };
      const p = this.current(s.id, e);
      return { ...base, state: working || s.id === 'approval' ? 'active' : 'waiting', ...p, percent: this.up(`${round}:${s.id}`, p.percent) };
    });
    const share = (by: 'weight' | 'time') => {
      const of = (s: VideoStep) => STEPS.find((x) => x.id === s.id)![by];
      const all = steps.reduce((n, s) => n + of(s), 0);
      return steps.reduce((n, s) => n + (of(s) * s.percent) / all, 0);
    };
    return {
      videoId: v?.id ?? null, title: v?.title ?? 'Choosing an idea', crew: v ? crewOf(v, lines) : [], steps, estimate: steps.some((s) => s.estimate) || reached < indexOf('upload'),
      percent: Math.min(99, Math.round(share('weight'))), left: v && v.status !== 'awaiting_approval' ? this.left(v, share('time') / 100, spent) : null,
    };
  }

  private current(id: StepId, e: EngineStatus): Part {
    if (id === 'idea') return { percent: e.phase === 'planning' ? this.timed(60_000) : 0, estimate: true, detail: 'Hermes is comparing ideas' };
    if (id === 'revision') return { percent: e.phase === 'producing' ? this.timed(20 * 60_000) : 0, estimate: true, detail: 'Claude is improving its own work, once' };
    if (id === 'inspection') return { percent: e.phase === 'producing' ? this.timed(90_000) : 0, estimate: true, detail: /fixing/.test(e.text) ? 'Claude is fixing what Hermes found' : 'Hermes is looking at the result' };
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
  if (id === 'revision') return l.text.startsWith('Revised');
  if (id === 'inspection') return /^(Inspected|Sent it back)/.test(l.text);
  if (id === 'title') return l.text.startsWith('Titled it ');
  if (id === 'upload') return /^(Uploaded|Published|The thumbnail)/.test(l.text);
  return stepOf(l.text, false) === id;
}
