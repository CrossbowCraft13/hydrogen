import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { z } from 'zod';
import type { Kept, Piece, Point, ProviderId, Settings, Task, Video } from '../shared/types';
import type { Claude, CraftServer } from './agents/claude';
import { aboutAi, BackError, DownError, LimitError, StalledError } from './agents/errors';
import { frameFacts, measureFacts, type Fact } from './agents/evidence';
import { craftFor, nameOf, sceneApps } from './agents/apps';
import * as P from './agents/prompts';
import type { Db } from './db';
import { guessFor } from './eta';
import type { Route, Router } from './providers/router';
import { checkVideo, type Measures, type MediaTools } from './studio/media';
import { linksOf, rulesOf } from './studio/footage';
import { checkPiece, fileOf, folderOf, type Plan } from './studio/pieces';

export interface Studio { blender: string | null; filmcraft: string | null; /** Missing or null means that there is no real footage. */ ytdlp?: string | null; media: MediaTools; encoders: string[]; gpu: boolean; craft: (dir: string) => CraftServer[] }

/** What may work on this video. The owner can leave programs out of a single video, and then nobody gets them. A channel has a switch for footage. */
export function allowed(studio: Studio, { order }: Pick<Video, 'order'>, { footage }: Pick<Settings, 'footage'>): Studio {
  if (!order) return footage ? studio : { ...studio, ytdlp: null };
  return {
    ...studio, blender: order.without.includes('blender') ? null : studio.blender, ytdlp: order.without.includes('ytdlp') ? null : studio.ytdlp,
    // Left out, FilmCraft does not edit. It is still the voice, unless nobody is to speak.
    filmcraft: order.narration ? studio.filmcraft : null,
    craft: (dir) => studio.craft(dir).filter((c) => !order.without.includes(c.id)),
  };
}

export interface MakerDeps {
  db: Db;
  claude: Pick<Claude, 'produce'>;
  router: Pick<Router, 'pick' | 'nextFree' | 'explain'>;
  /** Hermes, already connected to whoever answers for it. */
  ask: <T>(prompt: string, schema: z.ZodType<T>) => Promise<T>;
  studio: () => Promise<Studio>;
  /** What the finished file shows, in words. Empty when nobody can see it. */
  frames: (v: Video) => Promise<string>;
  /** How many specialists may work side by side with this AI. */
  team: (via: Route) => number;
  /** How many whole scenes may render side by side on this computer. */
  renders: number;
  cores: number;
  /** Where the tools read how much of the computer to take. */
  gear?: string;
  /** The computer is short of memory. */
  tight?: () => boolean;
  /** What Hermes said about the last videos, and what the channel keeps. */
  background: (v: Video) => { well: Point[]; badly: Point[]; look: string | null; kept: Kept[] };
  say: (text: string) => void;
  changed: () => void;
}

/** Whose conversation it is: the supervisor's is kept with the video, a specialist's with its piece. */
interface Holder { sessionId: string | null; via?: ProviderId | null }

interface Work { v: Video; holder: Holder; signal: AbortSignal; /** The whole assignment, for a new conversation. */ start: string; /** The same for a conversation that knows the video already. */ next?: string; piece?: Piece; begun: boolean; /** How often it was stopped already because it got nowhere. */ stalls?: number }

const MIN = 60_000;
/**
 * How long one run may take before Claude has to think again, in milliseconds: several times the usual. After two such stops
 * somebody else decides about a piece. Nobody can do that for the supervisor, so it then goes on.
 */
export function patienceFor(v: Video, p: Piece | undefined, crew: boolean, stalls: number): number | undefined {
  if (p) return Math.max(30 * MIN, 4 * guessFor(v, p));
  return stalls >= 2 ? undefined : crew ? 90 * MIN : Math.max(180 * MIN, 2 * guessFor(v));
}

/** These the supervisor looks at. A voice it cannot hear, and a model it sees in the scenes. */
const SHOWN: Piece['role'][] = ['scene', 'thumbnail'];
const isOpen = (p: Piece) => p.state === 'waiting' || p.state === 'working';
/** What others wait for comes first, then the longest work, and the thumbnail when there is room. */
const ORDER: Piece['role'][] = ['voice', 'model', 'scene', 'sound', 'thumbnail'];
const sooner = (a: Piece, b: Piece) => ORDER.indexOf(a.role) - ORDER.indexOf(b.role) || b.seconds - a.seconds;
/** Names of folders that Hydrogen itself uses. */
const TAKEN = ['voice', 'sound', 'thumbnail', 'before', 'footage'];

const SUPERVISOR = 'Supervisor';
const REVIEW = 'review.json';
const NOT_THERE = 'It is not there.';
const INTERRUPTED = 'You were interrupted while doing this. Look at what is already in the folder and continue from there.';
/** Whose work a piece is. Reading out a given text needs no big model. */
const taskOf = (p?: Piece): Task => (!p ? 'lead' : p.role === 'voice' ? 'quick' : 'build');

export const measuresOf = (dir: string): Measures | null => { try { return JSON.parse(readFileSync(join(dir, 'measures.json'), 'utf8')); } catch { return null; } };

/**
 * Makes one video. A supervisor plans it and hands it out. Specialists make their pieces side by side and report to it,
 * and it sends back what is not good enough. Then it puts the video together and revises it once, and Hermes inspects it once.
 * Every step is saved, and none of them can repeat without end.
 */
export class Maker {
  /** Runs that a backup does now, and could do for hours. */
  private readonly lent = new Set<AbortController>();

  constructor(private readonly d: MakerDeps) {}

  /** A backup is at work instead of the Claude plan. */
  get away() { return this.lent.size > 0; }
  /** Stops what the backups do, so that Claude can go on with it. What is in the folder stays. */
  comeBack() { for (const l of this.lent) l.abort(); }

  async make(v: Video, signal: AbortSignal): Promise<void> {
    const { db } = this.d;
    const studio = allowed(await this.d.studio(), v, this.d.db.settings());
    v.making ??= { step: 'assemble', pieces: [], inspection: null, begun: Boolean(v.sessionId) }; // Begun before there were teams.
    const m = v.making;
    m.pieces ??= (m.scenes ?? []).map((s) => ({ ...s, role: 'scene', needs: [] })); // Begun when there were only scenes.
    delete m.scenes;
    const go = (step: NonNullable<Video['making']>['step']) => { m.step = step; m.begun = false; db.saveVideo(v); this.d.changed(); };

    if (m.step === 'plan') {
      if (!await this.plan(v, studio, signal)) m.pieces = [];
      go(m.pieces.length ? 'scenes' : 'assemble');
    }
    if (m.step === 'scenes') {
      await this.crew(v, studio, signal);
      if (m.pieces.every((p) => p.role !== 'scene' || p.state === 'missing')) throw new Error('None of the scenes could be made.');
      go('assemble');
    }
    if (m.step === 'assemble') {
      this.d.say(v.feedback ? 'Claude is making your change' : m.pieces.length ? 'Claude is putting the video together' : 'Claude is making the video');
      const i = this.input(v, studio);
      const whole = this.context(i);
      if (v.feedback) await this.change(v, studio, signal, P.changePrompt(v.feedback), 3);
      else await this.finish(v, studio, signal, { start: whole, next: m.pieces.length ? P.assemblePrompt(i, m.pieces, false) : m.led ? `Make the whole video yourself after all.\n\n${whole}` : m.begun ? P.continuePrompt : whole, begun: Boolean(m.begun) }, 3);
      go(v.feedback || !m.team ? 'done' : 'revise');
    }
    if (m.step === 'revise') {
      this.d.say('Claude is revising the video');
      await this.improve(v, studio, signal, P.revisePrompt(await this.facts(v), this.route().sees));
      db.addActivity('claude', 'Revised the video', v.id);
      go('inspect');
    }
    if (m.step === 'inspect') {
      if (!m.inspection) {
        this.d.say('Hermes is inspecting the video');
        const facts = await this.facts(v);
        const r = facts.length ? await this.d.ask(P.inspectPrompt(v, facts), P.InspectionSchema) : { verdict: 'publish' as const, note: 'Nobody could look at the frames, so only the measurements were checked.', problems: [] };
        m.inspection = r.problems.length ? r : { ...r, verdict: 'publish' };
        db.saveVideo(v);
        db.addActivity('hermes', m.inspection.verdict === 'publish' ? `Inspected it: ${r.note}` : `Sent it back once: ${r.problems.join(' ')}`, v.id);
      }
      if (m.inspection.verdict === 'fix') {
        this.d.say('Claude is fixing what Hermes found');
        await this.improve(v, studio, signal, P.inspectionPrompt(m.inspection.problems));
      }
      go('done');
    }
  }

  private route(task: Task = 'lead'): Route {
    const via = this.d.router.pick('claude', task, this.d.db.settings().model);
    if (!via) throw new LimitError(this.d.router.nextFree('claude'));
    return via;
  }

  private input(v: Video, studio: Studio): P.ProduceInput {
    const s: Settings = this.d.db.settings();
    const craft = studio.craft(v.dir).map((c) => nameOf(c.id));
    return { video: v, settings: s, lessons: this.d.db.lessons(), craft, sees: this.route().sees, blender: Boolean(studio.blender), footage: studio.ytdlp ? { links: linksOf(v) } : null, ...this.d.background(v) };
  }

  /** Everything the supervisor knows, for a new conversation in the middle of the work. */
  private context(i: P.ProduceInput) { const { pieces } = i.video.making!; return pieces.length ? P.assemblePrompt(i, pieces, true) : P.producePrompt(i); }

  private async facts(v: Video): Promise<Fact[]> { return [...frameFacts(await this.d.frames(v)), ...measureFacts(measuresOf(v.dir))]; }

  /** One run of Claude. Goes on in the same conversation when there is one and the same AI is still at work. Returns its last words. */
  private async work(w: Work): Promise<string> {
    const { v, holder, piece } = w;
    const { db } = this.d;
    const via = this.route(taskOf(piece));
    const lent = via.id === 'claude' ? null : new AbortController();
    const studio = allowed(await this.d.studio(), v, this.d.db.settings());
    if ((holder.via ?? 'claude') !== via.id) holder.sessionId = null;
    holder.via = via.id;
    const crew = v.making!.pieces.length > 0;
    const name = piece?.name ?? (crew ? SUPERVISOR : null);
    const craft = studio.craft(v.dir);
    const run = (text: string) => this.d.claude.produce({
      job: {
        dir: v.dir, format: v.format, targetSeconds: v.brief.targetSeconds, blender: studio.blender, filmcraft: studio.filmcraft, media: studio.media, encoders: studio.encoders, gpu: studio.gpu, sees: via.sees, renders: this.d.renders,
        ...(studio.ytdlp ? { footage: { ytdlp: studio.ytdlp, links: linksOf(v), rules: rulesOf(db.settings()) } } : {}),
        ...(piece ? { part: piece.id, role: piece.role } : {}),
        threads: threadsFor(this.d.cores, crew ? this.d.renders : 1), cores: this.d.cores, gear: this.d.gear,
      },
      prompt: text, via: piece?.role === 'voice' ? { ...via, model: via.quick } : via, folder: piece && folderOf(piece), sessionId: holder.sessionId, patience: patienceFor(v, piece, crew, w.stalls ?? 0), craft: piece ? craftFor(piece, craft) : craft, signal: lent ? AbortSignal.any([w.signal, lent.signal]) : w.signal,
      onSession: (id) => { holder.sessionId = id; db.saveVideo(v); },
      onActivity: (t) => { db.addActivity('claude', name ? `${name}: ${t}` : t, v.id); this.d.changed(); },
    });
    const again = (text: string) => (w.begun ? `${text}\n\n${INTERRUPTED}` : text);
    if (lent) this.lent.add(lent);
    try {
      try { return await run(holder.sessionId ? (w.next === P.continuePrompt ? w.next : again(w.next ?? w.start)) : again(w.start)); } catch (e) {
        // The saved conversation can be gone, after Claude Code was reinstalled for example. The files are still here.
        if (!holder.sessionId || !/no conversation found|session.*not found/i.test((e as Error).message)) throw e;
        holder.sessionId = null;
        return await run(`${w.start}\n\n${INTERRUPTED}`);
      }
    } catch (e) {
      if (w.signal.aborted) throw e;
      if (e instanceof StalledError && !lent?.signal.aborted) { if (lent) this.lent.delete(lent); return await this.rethink(w, e, via, name); }
      throw lent?.signal.aborted ? new BackError() : this.d.router.explain(via, e as Error);
    } finally { if (lent) this.lent.delete(lent); }
  }

  /**
   * Goes on after a run that got nowhere. First Claude thinks again about what took so long, in the same conversation. The second
   * time someone new does, without the failed attempts in mind. After that it is not tried in the same way again.
   */
  private async rethink(w: Work, e: StalledError, via: Route, name: string | null): Promise<string> {
    const stalls = (w.stalls ?? 0) + 1;
    const goOn = stalls <= (e.kind === 'ai' ? 1 : 2);
    this.d.db.addActivity('hydrogen', `${name ? `${name}: ` : ''}${e.message}. ${!goOn ? 'Stopped it' : e.kind === 'ai' ? 'Asking again' : stalls === 1 ? 'Stopped it, and Claude thinks again about how to do it' : 'Stopped it, and a new Claude starts with fresh eyes'}`, w.v.id);
    this.d.changed();
    if (!goOn) throw e.kind === 'ai' ? new DownError(via.id, via.name, via.id === 'claude' ? null : via.model, `${e.message}.`) : e;
    if (stalls === 2) w.holder.sessionId = null;
    const note = P.rethinkPrompt(e, stalls === 2);
    // Who does it is decided again, too. By now the owner's first choice may be free.
    return this.work({ ...w, start: `${w.start}\n\n${note}`, next: note, begun: false, stalls });
  }

  /** The supervisor's plan. False when the video cannot be shared out, which is fine: then one Claude makes it all. */
  private async plan(v: Video, studio: Studio, signal: AbortSignal): Promise<boolean> {
    const { db } = this.d;
    const m = v.making!;
    const team = this.d.team(this.route());
    m.team = true;
    m.size = team;
    if (team < 2) return false;
    this.d.say('Claude is planning the work');
    const start = P.teamPrompt(this.input(v, studio), team);
    const read = () => this.read(v, studio);
    const begun = Boolean(m.begun);
    m.begun = true;
    m.led = true;
    db.saveVideo(v);
    let why = existsSync(join(v.dir, 'plan.json')) ? read() : NOT_THERE;
    // It may have been finished just before an interruption.
    if (why) { await this.work({ v, holder: v, signal, start, begun }); why = read() || this.oneProgram(v, studio); }
    if (why) { await this.work({ v, holder: v, signal, start: `${start}\n\n${P.planProblem(why)}`, next: P.planProblem(why), begun: false }); why = read(); }
    if (why) { db.addActivity('hydrogen', 'The work could not be shared out, so one Claude does all of it', v.id); return false; }
    db.addActivity('claude', `${SUPERVISOR}: Handed out ${m.pieces.length} pieces of work`, v.id);
    return true;
  }

  /** The owner wants the ArtCraft apps used as much as Blender. A plan that ignores them is questioned once, and the answer counts. */
  private oneProgram(v: Video, studio: Studio): string {
    const scenes = v.making!.pieces.filter((p) => p.role === 'scene');
    const others = sceneApps(studio.craft(v.dir).map((c) => nameOf(c.id))).slice(1);
    if (!studio.blender) return '';
    return scenes.length < 3 || !others.length || scenes.some((p) => p.app !== 'blender') ? '' : P.ALL_BLENDER;
  }

  /** Reads the supervisor's plan into the video. Returns what is wrong with it, or an empty text. */
  private read(v: Video, studio: Studio): string {
    const file = join(v.dir, 'plan.json');
    let plan: z.infer<typeof P.TeamPlanSchema>;
    try { plan = P.TeamPlanSchema.parse(JSON.parse(readFileSync(file, 'utf8'))); } catch (e) { return existsSync(file) ? (e as Error).message.slice(0, 600) : NOT_THERE; }
    const ids = [...plan.scenes, ...plan.models].map((x) => x.id);
    const twice = ids.find((id, n) => ids.indexOf(id) !== n || TAKEN.includes(id));
    if (twice) return `The id "${twice}" is used twice or reserved. Every scene and model needs its own.`;
    const uses = [...plan.scenes.flatMap((s) => s.uses), ...(plan.thumbnail?.uses ?? [])];
    const unknown = uses.find((id) => !plan.models.some((x) => x.id === id));
    if (unknown) return `"uses" names "${unknown}", which is not in "models". Things in the folder kept belong in the task instead.`;
    if (!studio.blender && plan.models.length) return 'There are no model builders, because Blender is not used for this video. Leave "models" and every "uses" empty, and describe what a scene shows in its own task.';
    const total = plan.scenes.reduce((n, s) => n + s.seconds, 0);
    if (total < v.brief.targetSeconds * .6 || total > v.brief.targetSeconds * 1.6) return `The scenes add up to ${total.toFixed(0)} seconds, but the video should run about ${v.brief.targetSeconds}.`;
    const lost = plan.lines.find((l) => { const s = plan.scenes.find((x) => x.id === l.scene); return !s || l.at >= s.seconds; });
    if (lost) return `The line "${lost.text.slice(0, 80)}" is not inside a scene. "at" counts from the start of its own scene.`;
    const style = P.styleFile(Boolean(studio.blender));
    if (!existsSync(join(v.dir, style))) return `It is fine, but ${style} is not there.`;

    const lines = studio.filmcraft ? plan.lines : [];
    const apps = sceneApps(studio.craft(v.dir).map((c) => nameOf(c.id)), Boolean(studio.blender));
    const piece = (id: string, role: Piece['role'], name: string, task: string, needs: string[] = [], seconds = 0): Piece => ({ id, role, name: name.replace(/:\s*/g, ' ').trim(), task, needs, seconds, state: 'waiting', sessionId: null, via: null });
    v.making!.lines = lines;
    v.making!.pieces = [
      ...(lines.length ? [piece('voice', 'voice', 'Voice', 'The narration')] : []),
      // A model that nobody uses would only cost time.
      ...plan.models.filter((x) => uses.includes(x.id)).map((x) => piece(x.id, 'model', x.name, x.task)),
      ...plan.scenes.map((x) => ({ ...piece(x.id, 'scene', x.name, x.task, x.uses, x.seconds), app: apps.includes(x.app) ? x.app : apps[0] })),
      piece('sound', 'sound', 'Sound', plan.sound, lines.length ? ['voice'] : []),
      // Without Blender the supervisor makes it at the end, from the best frame.
      ...(v.format === 'video' && studio.blender ? [piece('thumbnail', 'thumbnail', 'Thumbnail', plan.thumbnail?.task ?? 'The strongest moment of the video.', plan.thumbnail?.uses)] : []),
    ];
    return '';
  }

  /** Runs the specialists on everything that is open. Each starts as soon as what it needs is there, and the supervisor looks at the results meanwhile. */
  private async crew(v: Video, studio: Studio, signal: AbortSignal) {
    const { db } = this.d;
    const { pieces, step } = v.making!;
    const team = v.making!.size = Math.max(1, this.d.team(this.route()));
    const i = this.input(v, studio);
    const active = new Set<string>();
    const running = new Set<Promise<void>>();
    const told = new Set<string>();
    let looking = false;
    let stop: Error | null = null;
    const saved = () => { db.saveVideo(v); this.d.changed(); };
    const begin = (work: Promise<void>) => { const t: Promise<void> = work.catch((e) => { stop ??= e as Error; }).finally(() => running.delete(t)); running.add(t); };
    const there = (id: string) => { const p = pieces.find((x) => x.id === id); return !p || p.state === 'done' || p.state === 'missing'; };

    for (;;) {
      if (!stop && !signal.aborted) {
        const free = pieces.filter((p) => isOpen(p) && !active.has(p.id) && p.needs.every(there)).sort(sooner).slice(0, Math.max(0, (this.d.tight?.() ? 1 : team) - active.size));
        for (const p of free) {
          active.add(p.id);
          begin(this.specialist(v, p, i, studio, signal).finally(() => active.delete(p.id)));
        }
        const come = looking ? [] : pieces.filter((p) => p.state === 'ready');
        // The last one alone is looked at when the video is put together. Another round would only hold that up.
        if (come.length && (come.length > 1 || pieces.some(isOpen))) {
          looking = true;
          const also = pieces.filter((p) => p.state === 'done' && p.report && !SHOWN.includes(p.role) && !told.has(p.id));
          for (const p of also) told.add(p.id);
          begin(this.look(v, i, signal, come, also).finally(() => { looking = false; }));
        } else for (const p of come) p.state = p.problem ? 'missing' : 'done';
        saved();
        if (step === 'scenes' && active.size) this.d.say(`Claude is directing ${active.size === 1 ? 'a specialist' : `${active.size} specialists`}`);
      }
      if (!running.size) break;
      await Promise.race(running);
    }
    if (signal.aborted) throw new Error('Stopped');
    if (stop) throw stop;
    for (const p of pieces) if (p.role === 'model' && p.state === 'done' && !v.order) this.offer(v, p);
  }

  /** One specialist, from its task to its report. */
  private async specialist(v: Video, p: Piece, i: P.ProduceInput, studio: Studio, signal: AbortSignal) {
    const { db } = this.d;
    const { pieces, lines = [] } = v.making!;
    const plan: Plan = { format: v.format, pieces, lines };
    const begun = p.state === 'working';
    const file = join(v.dir, fileOf(p));
    // The first version is kept, in case the change breaks it.
    const safe = join(v.dir, '.hydrogen', p.id, `first-${p.role}`);
    if (p.note && !p.problem && !begun && existsSync(file)) { mkdirSync(join(v.dir, '.hydrogen', p.id), { recursive: true }); copyFileSync(file, safe); }
    mkdirSync(join(v.dir, folderOf(p)), { recursive: true });
    p.state = 'working';
    db.saveVideo(v);
    try {
      const task = P.piecePrompt({ ...i, sees: this.route(taskOf(p)).sees }, p, pieces, lines);
      const [start, next] = p.note ? [`${task}\n\n${P.pieceChangePrompt(p)}`, P.pieceChangePrompt(p)] : [task, undefined];
      let report = await this.work({ v, holder: p, piece: p, signal, start, next, begun });
      for (let round = 0; ; round++) {
        const problems = await checkPiece(studio.media, v.dir, p, plan);
        if (!problems.length) break;
        if (round >= 2) throw new Error(problems.join(' '));
        const fix = P.pieceFixPrompt(p, problems);
        report = await this.work({ v, holder: p, piece: p, signal, start: `${start}\n\n${fix}`, next: fix, begun: false });
      }
      p.report = report.trim().slice(0, 1200);
      delete p.problem;
      p.state = SHOWN.includes(p.role) && !p.returned ? 'ready' : 'done';
      db.addActivity('claude', `${p.name}: ${p.role === 'scene' ? 'Finished the scene' : 'Finished'}`, v.id);
    } catch (e) {
      if (signal.aborted || aboutAi(e)) throw e;
      // One piece that will not work must not hold up the others.
      if (p.note && existsSync(safe)) {
        copyFileSync(safe, file);
        p.state = 'done';
        db.addActivity('hydrogen', `${p.name}: The change did not work out, so the first version stays`, v.id);
      } else {
        p.problem = (e as Error).message.slice(0, 600);
        p.state = p.returned ? 'missing' : 'ready';
        db.addActivity('hydrogen', `${p.name}: This did not work out (${p.problem.slice(0, 200)}). The supervisor decides`, v.id);
      }
    }
    if (p.role === 'thumbnail' && p.state !== 'missing' && !p.problem) copyFileSync(file, join(v.dir, 'thumbnail.png'));
    rmSync(safe, { force: true });
    db.saveVideo(v);
  }

  /** The supervisor looks at what came in, and sends back what is not good enough. */
  private async look(v: Video, i: P.ProduceInput, signal: AbortSignal, come: Piece[], also: Piece[]) {
    try {
      rmSync(join(v.dir, REVIEW), { force: true });
      await this.work({ v, holder: v, signal, start: P.reportsPrompt(i, come, also, true), next: P.reportsPrompt(i, come, also, false), begun: false });
      this.sendBack(v, come);
    } catch (e) {
      if (signal.aborted || aboutAi(e)) throw e;
      this.d.db.addActivity('hydrogen', `The supervisor could not look at some pieces (${(e as Error).message.slice(0, 200)})`, v.id);
    }
    for (const p of come) if (p.state === 'ready') p.state = p.problem ? 'missing' : 'done';
    this.d.db.saveVideo(v);
  }

  /** Reads what the supervisor sent back. An unreadable list sends nothing back. */
  private sendBack(v: Video, from: Piece[]) {
    let back: z.infer<typeof P.SentBackSchema>['back'];
    try { ({ back } = P.SentBackSchema.parse(JSON.parse(readFileSync(join(v.dir, REVIEW), 'utf8')))); } catch { return; }
    for (const { id, why } of back) {
      const p = from.find((x) => x.id === id);
      if (!p) continue;
      p.note = why.slice(0, 2000);
      p.returned = true;
      if (p.problem || p.state === 'missing') p.sessionId = null; // Someone new, without the failed attempts in mind.
      p.state = 'waiting';
      this.d.db.addActivity('claude', `${SUPERVISOR}: Sent "${p.name}" back: ${why.slice(0, 300)}`, v.id);
    }
  }

  /** What the team built is offered to Hermes for later videos. */
  private offer(v: Video, p: Piece) {
    const [from, to] = [join(v.dir, folderOf(p)), join(v.dir, 'keep', p.id)];
    if (existsSync(join(from, 'about.txt')) && !existsSync(to)) cpSync(from, to, { recursive: true, filter: (f) => !/\.blend\d+$/.test(f) });
  }

  /** A change to the finished video. The supervisor changes the edit, and scenes go back to those who made them, all at the same time. */
  private async change(v: Video, studio: Studio, signal: AbortSignal, text: string, rounds: number) {
    const m = v.making!;
    const i = this.input(v, studio);
    const context = this.context(i);
    const begun = Boolean(m.begun);
    const pieces = m.pieces.filter((p) => p.role !== 'model' && p.role !== 'voice');
    if (!pieces.length || this.d.team(this.route()) < 2) return this.finish(v, studio, signal, { start: `${context}\n\n${text}`, next: text, begun }, rounds);
    if (!m.pieces.some(isOpen)) {
      m.begun = true;
      this.d.db.saveVideo(v);
      rmSync(join(v.dir, REVIEW), { force: true });
      const all = `${text}\n\n${P.handOutPrompt(pieces)}`;
      await this.work({ v, holder: v, signal, start: `${context}\n\n${all}`, next: all, begun });
      this.sendBack(v, pieces);
      this.d.db.saveVideo(v);
    }
    const back = m.pieces.filter(isOpen);
    if (!back.length) return this.finish(v, studio, signal, { start: `${context}\n\n${text}` }, rounds);
    await this.crew(v, studio, signal);
    const again = P.rejoinPrompt(back.map((p) => fileOf(p)));
    await this.finish(v, studio, signal, { start: `${context}\n\n${text}\n\n${again}`, next: again, begun: false }, rounds);
  }

  /** Runs Claude until the finished files pass the check, at most `rounds` times. Without `next` the work is done already, and only the check is left. */
  private async finish(v: Video, studio: Studio, signal: AbortSignal, o: { start: string; next?: string; begun?: boolean }, rounds: number) {
    const { db } = this.d;
    v.making!.begun = true;
    db.saveVideo(v);
    let next = o.next;
    let start = o.start;
    let begun = Boolean(o.begun);
    for (let round = 1; ; round++) {
      if (next) await this.work({ v, holder: v, signal, start, next, begun });
      begun = false;
      const report = await checkVideo(studio.media, v.dir, { format: v.format, targetSeconds: v.brief.targetSeconds });
      if (report.measures) writeFileSync(join(v.dir, 'measures.json'), JSON.stringify(report.measures));
      if (report.ok) return;
      db.addActivity('hydrogen', `The check found: ${report.problems.join(' ')}`, v.id);
      if (round >= rounds) throw new Error(report.problems.join(' '));
      next = P.fixPrompt(report.problems);
      start = `${o.start}\n\n${next}`;
    }
  }

  /** A change to a video that is already good. If it breaks something, the good one comes back. */
  private async improve(v: Video, studio: Studio, signal: AbortSignal, text: string) {
    const files = ['final.mp4', 'thumbnail.png', 'notes.md', 'measures.json'];
    const safe = join(v.dir, '.hydrogen', 'before');
    if (!v.making!.begun) {
      rmSync(safe, { recursive: true, force: true });
      mkdirSync(safe, { recursive: true });
      for (const f of files) if (existsSync(join(v.dir, f))) copyFileSync(join(v.dir, f), join(safe, f));
    }
    try { await this.change(v, studio, signal, text, 2); } catch (e) {
      if (signal.aborted || aboutAi(e)) throw e;
      for (const f of files) if (existsSync(join(safe, f))) copyFileSync(join(safe, f), join(v.dir, f));
      this.d.db.addActivity('hydrogen', 'The change made it worse, so the version before it is used', v.id);
    }
    rmSync(safe, { recursive: true, force: true });
  }
}

/** From 1 for a small computer to 4 for a big one. */
const sizeOf = (cores: number, memoryGb: number) => (cores >= 12 && memoryGb >= 30 ? 4 : cores >= 8 && memoryGb >= 15 ? 3 : cores >= 4 && memoryGb >= 7 ? 2 : 1);

/**
 * How many whole scenes render at the same time. Never more than two: one render already uses all the cores or the whole
 * graphics card it is given, so more of them are not done sooner, and each holds its scene in memory.
 */
export const renderRoom = (cores: number, memoryGb: number) => Math.min(2, sizeOf(cores, memoryGb));

/** Processor threads for one of `renders` that run side by side. One or two are left for the owner. */
export const threadsFor = (cores: number, renders: number) => Math.max(1, Math.floor((cores - (cores >= 8 ? 2 : cores >= 4 ? 1 : 0)) / renders));

/**
 * How many specialists work at the same time when the owner leaves it to Hydrogen. More than can render at once:
 * most of the time a specialist thinks and writes, and renders take turns.
 */
export function teamSize(chosen: number | null, via: Pick<Route, 'id'>, kind: string | null, cores: number, memoryGb: number): number {
  if (chosen) return Math.min(8, Math.max(1, chosen));
  if (kind === 'local') return 1; // The same graphics card thinks and renders.
  const size = sizeOf(cores, memoryGb);
  if (kind === 'free') return Math.min(2, size); // Free accounts only take a few requests a minute.
  return [1, 3, 5, 6][size - 1];
}
