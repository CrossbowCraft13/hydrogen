import type { Live, LiveCall, NodeId, Role } from '../shared/types';
import { basename } from 'node:path';
import type { Claude, ProduceOptions } from './agents/claude';
import type { Hermes } from './agents/hermes';
import type { YouTube } from './youtube';

const KEEP = 120;

/** Which program a line of Claude's activity is about. The lines come from describeTool. */
export function toolNode(text: string): NodeId | null {
  if (/ in Blender$/.test(text)) return 'blender';
  if (/ with yt-dlp$/.test(text)) return 'ytdlp';
  const craft = /^Working in (\w+)Craft$/.exec(text);
  if (craft) return `${craft[1].toLowerCase()}craft`;
  if (text === 'Recording narration') return 'filmcraft';
  const lost = /^(\w+Craft) did not start$/.exec(text);
  if (lost) return lost[1].toLowerCase();
  if (/^(Editing picture|Checking the finished|Looking at)/.test(text)) return 'ffmpeg';
  if (/^(Writing|Changing) /.test(text)) return 'files';
  return null;
}

/** Records who talks to whom, for the live view. It only watches: calls pass through unchanged. */
export class LiveLog {
  private next = 1;
  private readonly startedAt: number;
  private readonly active = new Map<number, LiveCall>();
  private recent: LiveCall[] = [];
  private readonly stats = new Map<NodeId, { calls: number; failed: number; done: number; ms: number; last: { at: number; text: string } }>();

  constructor(private readonly changed: () => void, private readonly now: () => number = Date.now) { this.startedAt = now(); }

  /** Starts a call. The returned function ends it. */
  begin(from: NodeId, to: NodeId, text: string, channelId: string | null): (ok?: boolean) => void {
    const call: LiveCall = { id: this.next++, at: this.now(), from, to, text, channelId, ms: null, ok: null };
    this.active.set(call.id, call);
    this.recent = [call, ...this.recent].slice(0, KEEP);
    const s = this.stats.get(to) ?? { calls: 0, failed: 0, done: 0, ms: 0, last: { at: 0, text: '' } };
    s.calls++;
    s.last = { at: call.at, text };
    this.stats.set(to, s);
    this.changed();
    return (ok = true) => {
      if (!this.active.delete(call.id)) return;
      call.ms = this.now() - call.at;
      call.ok = ok;
      s.done++;
      s.ms += call.ms;
      if (!ok) s.failed++;
      this.changed();
    };
  }

  /** Something that is said in passing: it shows, but it is not work that takes time. */
  note(from: NodeId, to: NodeId, text: string, channelId: string | null) {
    this.recent = [{ id: this.next++, at: this.now(), from, to, text, channelId, ms: 0, ok: true }, ...this.recent].slice(0, KEEP);
    this.changed();
  }

  async track<T>(from: NodeId, to: NodeId, text: string, channelId: string | null, work: () => Promise<T>): Promise<T> {
    const end = this.begin(from, to, text, channelId);
    try { const r = await work(); end(true); return r; } catch (e) { end(false); throw e; }
  }

  view(nodes: { id: NodeId; name: string; ready: boolean; role?: Role }[]): Live {
    return {
      startedAt: this.startedAt,
      nodes: nodes.map((n) => {
        const s = this.stats.get(n.id);
        return { ...n, calls: s?.calls ?? 0, failed: s?.failed ?? 0, averageMs: s?.done ? s.ms / s.done : null, last: s?.last ?? null };
      }),
      active: [...this.active.values()],
      recent: this.recent.slice(0, 60),
    };
  }
}

const HERMES: [RegExp, string][] = [
  [/^Decide the next video/, 'Choosing the next video'], [/^The video is finished/, 'Writing the title and description'],
  [/is published\. It cannot/, 'Rating the video'], [/^Take a quick look/, 'Inspecting the video'], [/^Study the results/, 'Studying the results'],
  [/^The owner writes to you/, 'Talking with you'],
];

/** What Hermes passes on to Claude once it has decided. */
const STUDY = 'Studying the results';
const TELLS: Record<string, (r: Record<string, any>) => string | null> = {
  'Choosing the next video': (r) => (r.title ? `The brief: ${r.title}` : null),
  'Inspecting the video': (r) => (r.verdict === 'fix' ? `Sending it back once: ${r.problems?.[0] ?? r.note}` : 'Good enough to publish'),
  'Rating the video': (r) => (r.score ? `Rated it ${Math.round(r.score)}/10, for the next video` : null),
  [STUDY]: (r) => (r.lessons?.length ? `Learned: ${r.lessons[0].text}` : 'What the results mean for the next video'),
};

export function watchHermes(h: Hermes, live: LiveLog, channel: string): Pick<Hermes, 'ask' | 'writeSoul'> {
  return {
    writeSoul: (t) => h.writeSoul(t),
    ask: (prompt, schema, o) => {
      const text = HERMES.find(([r]) => r.test(prompt))?.[1] ?? 'Thinking';
      // Hermes thinks with the owner's Claude or with another AI, so a question to Hermes is always one to that AI too.
      const brain = !o?.via || o.via.id === 'claude' ? 'claude' : 'ai';
      const think = () => live.track('hermes', brain, text, channel, () => h.ask(prompt, schema, o));
      return live.track('hydrogen', 'hermes', text, channel, () => (text === STUDY ? live.track('hermes', 'analytics', text, channel, think) : think())).then((r) => {
        const said = TELLS[text]?.(r as Record<string, any>);
        if (said) live.note('hermes', 'claude', said, channel);
        return r;
      });
    },
  };
}

const PIECES: [RegExp, string][] = [[/^scenes\//, 'Animating'], [/^models\//, 'Building'], [/^voice$/, 'Recording the voice'], [/^sound$/, 'Making the sound'], [/^thumbnail$/, 'Making the thumbnail']];
/** The place of one specialist in the live view. Different videos have pieces with the same name. */
export const crewNode = (dir: string, piece: string) => `crew:${basename(dir)}:${piece}`;
const pieceText = (folder: string) => { const [start, text] = PIECES.find(([r]) => r.test(folder)) ?? [/^/, 'Making']; return folder.includes('/') ? `${text} ${folder.replace(start, '').replace(/-/g, ' ')}` : text; };

export function watchClaude(c: Claude, live: LiveLog, channel: string): Pick<Claude, 'produce' | 'look' | 'ask'> {
  return {
    ask: (...a) => live.track('hydrogen', 'claude', 'Judging comments', channel, () => c.ask(...a)),
    look: (...a) => live.track('hydrogen', 'claude', 'Looking at pictures', channel, () => c.look(...a)),
    produce: async (o: ProduceOptions) => {
      // Claude reports when it starts a tool, not when the tool ends. The next one starting means the last one is done.
      let end: ((ok?: boolean) => void) | null = null;
      const me: NodeId = o.job?.part ? crewNode(o.job.dir, o.job.part) : 'claude';
      try {
        const said = await live.track(o.folder ? 'claude' : 'hydrogen', me, o.folder ? pieceText(o.folder) : 'Making the video', channel, () => c.produce({
          ...o,
          onActivity: (t) => {
            const node = toolNode(t);
            end?.();
            end = node ? live.begin(me, node, t, channel) : null;
            if (/ did not start$/.test(t)) { end?.(false); end = null; }
            o.onActivity(t);
          },
        }));
        if (o.folder) live.note(me, 'claude', `Report: ${(said ?? '').trim().split(/(?<=[.!?])\s/)[0]?.slice(0, 160) || 'Finished'}`, channel);
        return said;
      } finally { (end as ((ok?: boolean) => void) | null)?.(); }
    },
  };
}

const CALLS: Partial<Record<keyof YouTube, [NodeId, string]>> = {
  upload: ['youtube', 'Uploading a video'], setThumbnail: ['youtube', 'Setting the thumbnail'], videoState: ['youtube', 'Checking a scheduled video'],
  channel: ['youtube', 'Reading the channel'], updateChannel: ['youtube', 'Updating the channel'], setBanner: ['youtube', 'Sending the banner'],
  uploads: ['youtube', 'Listing the posted videos'],
  study: ['youtube', 'Looking at another channel'], feel: ['youtube', 'Looking at another channel'], find: ['youtube', 'Looking for a channel'], deleteVideo: ['youtube', 'Deleting a video'],
  comments: ['youtube', 'Reading comments'], threads: ['youtube', 'Reading new comments'], replies: ['youtube', 'Reading replies'], moderate: ['youtube', 'Moderating comments'], niche: ['youtube', 'Looking at what is popular'],
  videoMetrics: ['analytics', 'Reading video results'], channelDays: ['analytics', 'Reading channel results'], retention: ['analytics', 'Reading where viewers leave'],
};

/** `hermes` says if Hermes is at work, so that what it asks YouTube for is shown as its own. */
export function watchYouTube(y: YouTube, live: LiveLog, channel: string, hermes: () => boolean = () => false): YouTube {
  return new Proxy(y, {
    get(target, key) {
      const v = Reflect.get(target, key, target);
      if (typeof v !== 'function') return v;
      const call = CALLS[key as keyof YouTube];
      return call ? (...a: unknown[]) => live.track(hermes() ? 'hermes' : 'hydrogen', call[0], call[1], channel, () => v.apply(target, a)) : v.bind(target);
    },
  });
}
