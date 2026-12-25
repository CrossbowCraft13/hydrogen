import type { CrewMember, EngineStatus, Mode, Piece, StepId, Video, VideoProgress, VideoStep } from '../shared/types';
import { toolNode } from './live';
import { readAllNotes, type StudioNotes } from './studio/notes';
import type { Db } from './db';
import { Eta } from './eta';

const FPS = 30;
/** `weight` is a step's part of the percentage. */
const STEPS: { id: StepId; name: string; who: VideoStep['who']; weight: number }[] = [
  { id: 'idea', name: 'Idea', who: 'hermes', weight: 4 }, { id: 'scenes', name: 'Plan', who: 'claude', weight: 10 }, { id: 'animation', name: 'Animation', who: 'claude', weight: 38 },
  { id: 'sound', name: 'Sound', who: 'claude', weight: 8 }, { id: 'edit', name: 'Edit', who: 'claude', weight: 12 }, { id: 'revision', name: 'Revision', who: 'claude', weight: 9 },
  { id: 'inspection', name: 'Inspection', who: 'hermes', weight: 4 }, { id: 'title', name: 'Title', who: 'hermes', weight: 5 },
  { id: 'approval', name: 'Approval', who: 'you', weight: 0 }, { id: 'upload', name: 'Upload', who: 'hydrogen', weight: 10 },
];
/** What the engine says while a single video is planned, before the video itself exists. */
const PLANS_ORDER = /planning your video/;
const MAKING: StepId[] = ['scenes', 'animation', 'sound', 'edit'];
const indexOf = (id: StepId) => STEPS.findIndex((s) => s.id === id);
/** Which step the video is at, by its saved state. The four steps of making count as one here. */
function reachedBy(v: Video): number {
  if (v.status === 'describing') return indexOf('title');
  if (v.status === 'awaiting_approval') return indexOf('approval');
  if (v.status === 'publishing' || v.status === 'finished') return indexOf('upload');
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
  if (/ (?:in Blender|with yt-dlp)$/.test(text) || /^Working in (Effect|Ani|Photo|Vector|Material|Texture)Craft$/.test(text)) return 'animation';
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

/** Which programs worked on a video, and how often. Counted from its own activity, so a restart of Hydrogen forgets nothing. */
export function usedIn(lines: Line[]): { id: string; times: number }[] {
  const times = new Map<string, number>();
  for (const l of lines) { const id = toolNode(plainLine(l.text)); if (id && id !== 'files' && !/did not start$/.test(l.text)) times.set(id, (times.get(id) ?? 0) + 1); }
  return [...times].map(([id, n]) => ({ id, times: n })).sort((a, b) => b.times - a.times);
}

/** Follows one channel's work. Percentages only ever go up within a video. */
export class ProgressMeter {
  private phase = '';
  private since = 0;
  private best = new Map<string, number>();
  private last: { at: number; id: string } | null = null;
  private readonly spent = new Map<string, number>();

  private readonly eta: Eta;
  /** The video at the last look. */
  private seen: string | null = null;

  constructor(private readonly db: Db, private readonly now: () => number = Date.now, shared: Db = db) { this.eta = new Eta(db, shared); this.eta.lookBack(); }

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

  private timed(fallback: number) { return nearing(this.now() - this.since, this.usual(this.phase, fallback)); }

  read(e: EngineStatus, mode: Mode): VideoProgress | null {
    this.follow(e);
    const v = this.db.videos('planned', 'producing', 'describing', 'publishing')[0] ?? this.db.videos('awaiting_approval', 'finished')[0] ?? null;
    // The upload ends with the video out of sight, so its clock is stopped with one more look.
    if (this.seen && this.seen !== v?.id) { const past = this.db.video(this.seen); if (past) this.eta.follow(past, this.spent.get(past.id) ?? 0); }
    this.seen = v?.id ?? null;
    if (e.phase === 'learning') {
      const text = /rating/.test(e.text) ? 'Rating the video' : /^Getting a feel/.test(e.text) ? 'Studying another channel' : 'Studying the results';
      const percent = Math.round(this.timed(90_000));
      return { videoId: null, title: text, percent, estimate: true, left: null, spent: null, running: false, known: 0, tools: [], crew: [], steps: [{ id: 'learn', name: 'Learn', who: 'hermes', state: 'active', percent, estimate: true, detail: text, log: [] }] };
    }
    if (!v && e.phase !== 'planning') return null;
    const reached = v ? reachedBy(v) : 0;
    const lines = v ? this.db.activityOf(v.id) : [];
    const made = v && reached === 1 ? making(v, lines, readAllNotes(v.dir, v.making?.pieces?.map((x) => x.id) ?? [])) : null;
    const round = `${v?.id ?? 'plan'}:${lines.filter((l) => l.text === 'Finished the video').length}`;
    const working = ['planning', 'producing', 'describing', 'publishing'].includes(e.phase);
    const spent = this.clock(v, working);
    if (v) this.eta.follow(v, spent);

    const single = Boolean(v?.order) || PLANS_ORDER.test(e.text);
    const steps = STEPS.filter((s) => (v && !v.making?.team && v.making?.step !== 'plan' ? s.id !== 'revision' && s.id !== 'inspection' : true) && (s.id !== 'approval' || mode === 'manual' || v?.status === 'awaiting_approval') && !(single && s.id === 'upload')).map((s): VideoStep => {
      const place = STEPS.indexOf(s);
      const base = { id: s.id, name: single && s.id === 'approval' ? 'Your review' : s.name, who: s.who, log: made?.log.get(s.id)?.slice(-8).reverse() ?? lines.filter((l) => stepLines(s.id, l)).slice(-8).reverse() };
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
    const weight = (s: VideoStep) => STEPS.find((x) => x.id === s.id)!.weight;
    const share = steps.reduce((n, s) => n + weight(s) * s.percent, 0) / steps.reduce((n, s) => n + weight(s), 0);
    return {
      videoId: v?.id ?? null, title: v?.title ?? (single ? 'Your video' : 'Choosing an idea'), crew: v ? crewOf(v, lines) : [], steps, estimate: steps.some((s) => s.estimate) || reached < indexOf('upload'),
      percent: v?.status === 'finished' ? 100 : Math.min(99, Math.round(share)), left: v && !['awaiting_approval', 'finished'].includes(v.status) ? this.eta.left(v, spent) : null,
      spent: v ? spent : null, running: Boolean(v) && working, known: this.eta.known(), tools: usedIn(lines),
    };
  }

  private current(id: StepId, e: EngineStatus): Part {
    if (id === 'idea') return { percent: e.phase === 'planning' ? this.timed(60_000) : 0, estimate: true, detail: PLANS_ORDER.test(e.text) ? 'Hermes is planning what you ordered' : 'Hermes is comparing ideas' };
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
