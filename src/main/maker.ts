import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { z } from 'zod';
import type { Kept, Point, ProviderId, Scene, Settings, Video } from '../shared/types';
import type { Claude, CraftServer } from './agents/claude';
import { KeyError, LimitError, SignedOutError } from './agents/errors';
import { frameFacts, measureFacts, type Fact } from './agents/evidence';
import * as P from './agents/prompts';
import type { Db } from './db';
import type { Route, Router } from './providers/router';
import { checkScene, checkVideo, type Measures, type MediaTools } from './studio/media';

export interface Studio { blender: string | null; filmcraft: string | null; media: MediaTools; encoders: string[]; gpu: boolean; craft: (dir: string) => CraftServer[] }

export interface MakerDeps {
  db: Db;
  claude: Pick<Claude, 'produce'>;
  router: Pick<Router, 'pick' | 'nextFree' | 'explain'>;
  /** Hermes, already connected to whoever answers for it. */
  ask: <T>(prompt: string, schema: z.ZodType<T>) => Promise<T>;
  studio: () => Promise<Studio>;
  /** What the finished file shows, in words. Empty when nobody can see it. */
  frames: (v: Video) => Promise<string>;
  /** How many Claudes may work side by side with this AI. */
  team: (via: Route) => number;
  cores: number;
  /** What Hermes said about the last videos, and what the channel keeps. */
  background: (v: Video) => { well: Point[]; badly: Point[]; look: string | null; kept: Kept[] };
  say: (text: string) => void;
  changed: () => void;
}

/** Whose conversation it is: the lead's is kept with the video, an animator's with the scene. */
interface Holder { sessionId: string | null; via?: ProviderId | null }

interface Work { v: Video; holder: Holder; signal: AbortSignal; /** The whole assignment, for a new conversation. */ start: string; /** The same for a conversation that knows the video already. */ next?: string; scene?: Scene; begun: boolean; threads?: number }

const INTERRUPTED = 'You were interrupted while doing this. Look at what is already in the folder and continue from there.';
/** Problems that have nothing to do with the work itself. */
const outside = (e: unknown) => e instanceof LimitError || e instanceof SignedOutError || e instanceof KeyError;

export const measuresOf = (dir: string): Measures | null => { try { return JSON.parse(readFileSync(join(dir, 'measures.json'), 'utf8')); } catch { return null; } };

/**
 * Makes one video: a lead prepares, several Claudes animate side by side, the lead puts it together, Claude revises once
 * and Hermes inspects once. Every step is saved, and none of them can repeat without end.
 */
export class Maker {
  constructor(private readonly d: MakerDeps) {}

  async make(v: Video, signal: AbortSignal): Promise<void> {
    const { db } = this.d;
    const studio = await this.d.studio();
    v.making ??= { step: 'assemble', scenes: [], inspection: null, begun: Boolean(v.sessionId) }; // Begun before there were teams.
    const m = v.making;
    const go = (step: NonNullable<Video['making']>['step']) => { m.step = step; m.begun = false; db.saveVideo(v); this.d.changed(); };

    if (m.step === 'plan') {
      if (!await this.plan(v, signal)) m.scenes = [];
      go(m.scenes.length ? 'scenes' : 'assemble');
    }
    if (m.step === 'scenes') { await this.scenes(v, studio, signal); go('assemble'); }
    if (m.step === 'assemble') {
      this.d.say(v.feedback ? 'Claude is making your change' : m.scenes.length ? 'Claude is putting the video together' : 'Claude is making the video');
      const i = this.input(v, studio);
      const change = v.feedback ? P.changePrompt(v.feedback) : null;
      const whole = m.scenes.length ? P.assemblePrompt(i, m.scenes, true) : P.producePrompt(i);
      await this.finish(v, studio, signal, change ? `${whole}\n\n${change}` : whole, change ?? (m.scenes.length ? P.assemblePrompt(i, m.scenes, false) : m.led ? `Make the whole video yourself after all.\n\n${whole}` : m.begun ? P.continuePrompt : whole), 3);
      go(v.feedback || !m.team ? 'done' : 'revise');
    }
    if (m.step === 'revise') {
      this.d.say('Claude is revising the video');
      const facts = await this.facts(v);
      const text = P.revisePrompt(facts, this.route().sees);
      await this.improve(v, studio, signal, text);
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

  private route(): Route {
    const via = this.d.router.pick('claude', this.d.db.settings().model);
    if (!via) throw new LimitError(this.d.router.nextFree('claude'));
    return via;
  }

  private input(v: Video, studio: Studio): P.ProduceInput {
    const s: Settings = this.d.db.settings();
    const craft = studio.craft(v.dir).map((c) => c.id.replace(/^./, (x) => x.toUpperCase()).replace('craft', 'Craft'));
    return { video: v, settings: s, lessons: this.d.db.lessons(), craft, sees: this.route().sees, ...this.d.background(v) };
  }

  private async facts(v: Video): Promise<Fact[]> { return [...frameFacts(await this.d.frames(v)), ...measureFacts(measuresOf(v.dir))]; }

  /** One run of Claude. Goes on in the same conversation when there is one and the same AI is still at work. */
  private async work(w: Work): Promise<void> {
    const { v, holder, scene } = w;
    const { db } = this.d;
    const via = this.route();
    const studio = await this.d.studio();
    if ((holder.via ?? 'claude') !== via.id) holder.sessionId = null;
    holder.via = via.id;
    const run = (text: string) => this.d.claude.produce({
      job: {
        dir: v.dir, format: v.format, targetSeconds: v.brief.targetSeconds, blender: studio.blender, filmcraft: studio.filmcraft, media: studio.media, encoders: studio.encoders, gpu: studio.gpu, sees: via.sees,
        ...(scene ? { part: scene.id, threads: w.threads } : {}),
      },
      prompt: text, via, folder: scene ? `scenes/${scene.id}` : undefined, sessionId: holder.sessionId, craft: studio.craft(v.dir), signal: w.signal,
      onSession: (id) => { holder.sessionId = id; db.saveVideo(v); },
      onActivity: (t) => { db.addActivity('claude', scene ? `${scene.name}: ${t}` : t, v.id); this.d.changed(); },
    });
    const again = (text: string) => (w.begun ? `${text}\n\n${INTERRUPTED}` : text);
    try {
      try { await run(holder.sessionId ? (w.next === P.continuePrompt ? w.next : again(w.next ?? w.start)) : again(w.start)); } catch (e) {
        // The saved conversation can be gone, after Claude Code was reinstalled for example. The files are still here.
        if (!holder.sessionId || !/no conversation found|session.*not found/i.test((e as Error).message)) throw e;
        holder.sessionId = null;
        await run(`${w.start}\n\n${INTERRUPTED}`);
      }
    } catch (e) { throw w.signal.aborted ? e : this.d.router.explain(via, e as Error); }
  }

  /** The lead's part. False when the video cannot be split, which is fine: then one Claude makes it all. */
  private async plan(v: Video, signal: AbortSignal): Promise<boolean> {
    const { db } = this.d;
    const m = v.making!;
    const team = this.d.team(this.route());
    m.team = true;
    if (team < 2) return false;
    this.d.say('Claude is preparing the scenes');
    const studio = await this.d.studio();
    const start = P.leadPrompt(this.input(v, studio), team);
    const file = join(v.dir, 'plan.json');
    const begun = Boolean(m.begun);
    m.begun = true;
    m.led = true;
    db.saveVideo(v);
    let why = existsSync(file) ? this.read(v, file) : 'It is not there.';
    // It may have been finished just before an interruption.
    if (why) { await this.work({ v, holder: v, signal, start, begun }); why = this.read(v, file); }
    if (why) { await this.work({ v, holder: v, signal, start: `${start}\n\n${P.planProblem(why)}`, next: P.planProblem(why), begun: false }); why = this.read(v, file); }
    if (why) { db.addActivity('hydrogen', 'The video could not be split into scenes, so one Claude makes all of it', v.id); return false; }
    if (m.scenes.length < 2) return false;
    db.addActivity('claude', `Split the video into ${m.scenes.length} scenes`, v.id);
    return true;
  }

  /** Reads the lead's plan into the video. Returns what is wrong with it, or an empty text. */
  private read(v: Video, file: string): string {
    let plan: z.infer<typeof P.ScenePlanSchema>;
    try { plan = P.ScenePlanSchema.parse(JSON.parse(readFileSync(file, 'utf8'))); } catch (e) { return existsSync(file) ? (e as Error).message.slice(0, 600) : 'It is not there.'; }
    if (new Set(plan.scenes.map((s) => s.id)).size !== plan.scenes.length) return 'Two scenes have the same id.';
    const total = plan.scenes.reduce((n, s) => n + s.seconds, 0);
    if (total < v.brief.targetSeconds * .6 || total > v.brief.targetSeconds * 1.6) return `The scenes add up to ${total.toFixed(0)} seconds, but the video should run about ${v.brief.targetSeconds}.`;
    v.making!.scenes = plan.scenes.map((s) => ({ ...s, state: 'waiting', sessionId: null, via: null }));
    return '';
  }

  private async scenes(v: Video, studio: Studio, signal: AbortSignal) {
    const { db } = this.d;
    const { scenes } = v.making!;
    const team = Math.max(1, Math.min(this.d.team(this.route()), scenes.length));
    this.d.say(team > 1 ? `${team} Claudes are animating` : 'Claude is animating');
    const threads = team > 1 ? Math.max(2, Math.floor(this.d.cores / team)) : undefined;
    const i = this.input(v, studio);
    const queue = scenes.filter((s) => s.state === 'waiting' || s.state === 'working');
    let stop: Error | null = null;
    const animator = async () => {
      while (!stop && !signal.aborted) {
        const scene = queue.shift();
        if (!scene) return;
        const begun = scene.state === 'working';
        scene.state = 'working';
        db.saveVideo(v);
        this.d.changed();
        try {
          await this.scene(v, scene, i, studio, signal, begun, threads);
          scene.state = 'done';
          db.addActivity('claude', `${scene.name}: Finished the scene`, v.id);
        } catch (e) {
          if (signal.aborted || outside(e)) { stop = e as Error; return; }
          // One scene that will not work must not hold up the others. The lead makes it at the end.
          scene.state = 'missing';
          db.addActivity('hydrogen', `${scene.name}: This scene did not work out (${(e as Error).message.slice(0, 200)}). The lead takes it over`, v.id);
        }
        db.saveVideo(v);
        this.d.changed();
      }
    };
    await Promise.all(Array.from({ length: team }, animator));
    if (stop) throw stop;
    if (signal.aborted) throw new Error('Stopped');
    if (scenes.every((s) => s.state === 'missing')) throw new Error('None of the scenes could be made.');
  }

  private async scene(v: Video, scene: Scene, i: P.ProduceInput, studio: Studio, signal: AbortSignal, begun: boolean, threads?: number) {
    const file = join(v.dir, 'scenes', scene.id, 'scene.mp4');
    mkdirSync(join(v.dir, 'scenes', scene.id), { recursive: true });
    const start = P.scenePrompt(i, scene, v.making!.scenes);
    await this.work({ v, holder: scene, scene, signal, start, begun, threads });
    for (let round = 0; ; round++) {
      const problems = await checkScene(studio.media, file, v.format, scene.seconds);
      if (!problems.length) return;
      if (round >= 2) throw new Error(problems.join(' '));
      const fix = P.sceneFixPrompt(scene, problems);
      await this.work({ v, holder: scene, scene, signal, start: `${start}\n\n${fix}`, next: fix, begun: false, threads });
    }
  }

  /** Runs Claude until the finished files pass the check, at most `rounds` times. */
  private async finish(v: Video, studio: Studio, signal: AbortSignal, start: string, next: string, rounds: number) {
    const { db } = this.d;
    const m = v.making!;
    let begun = Boolean(m.begun);
    let text = { start, next };
    m.begun = true;
    db.saveVideo(v);
    for (let round = 1; ; round++) {
      await this.work({ v, holder: v, signal, ...text, begun });
      begun = false;
      const report = await checkVideo(studio.media, v.dir, { format: v.format, targetSeconds: v.brief.targetSeconds });
      if (report.measures) writeFileSync(join(v.dir, 'measures.json'), JSON.stringify(report.measures));
      if (report.ok) return;
      db.addActivity('hydrogen', `The check found: ${report.problems.join(' ')}`, v.id);
      if (round >= rounds) throw new Error(report.problems.join(' '));
      const fix = P.fixPrompt(report.problems);
      text = { start: `${start}\n\n${fix}`, next: fix };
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
    const i = this.input(v, studio);
    const context = v.making!.scenes.length ? P.assemblePrompt(i, v.making!.scenes, true) : P.producePrompt(i);
    try { await this.finish(v, studio, signal, `${context}\n\n${text}`, text, 2); } catch (e) {
      if (signal.aborted || outside(e)) throw e;
      for (const f of files) if (existsSync(join(safe, f))) copyFileSync(join(safe, f), join(v.dir, f));
      this.d.db.addActivity('hydrogen', 'The change made it worse, so the version before it is used', v.id);
    }
    rmSync(safe, { recursive: true, force: true });
  }
}

/** How many Claudes work on one video when the owner leaves it to Hydrogen. Each one needs room to render. */
export function teamSize(chosen: number | null, via: Pick<Route, 'id'>, kind: string | null, cores: number, memoryGb: number): number {
  if (chosen) return Math.min(6, Math.max(1, chosen));
  if (kind === 'local') return 1; // The same graphics card thinks and renders.
  const room = cores >= 12 && memoryGb >= 30 ? 4 : cores >= 8 && memoryGb >= 15 ? 3 : cores >= 4 && memoryGb >= 7 ? 2 : 1;
  return kind === 'free' ? Math.min(2, room) : room;
}
