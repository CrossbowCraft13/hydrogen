export type Mode = 'manual' | 'auto';
export type Format = 'video' | 'short';
export type FormatPref = 'auto' | 'video' | 'short' | 'both';
/** A theme: its background, its gradient and its surfaces. Whether it is light or dark is the setting `theme`. */
export type Skin = 'hydrogen' | 'aurora' | 'ocean' | 'sunset' | 'ember' | 'orchid' | 'neon' | 'cosmos' | 'graphite';
export type View = 'simple' | 'advanced';

/** Who answers for Claude Code and Hermes. `claude` is the owner's own Claude plan; the others are listed in main/providers/presets.ts. */
export type ProviderId = 'claude' | (string & {});
/** What an AI is asked to do. Each can have its own model of the same AI. Listed with their words in shared/tasks.ts. */
export type Task = 'lead' | 'build' | 'words' | 'quick' | 'look';
/** How much of the computer Hydrogen takes. See main/gear.ts. */
export type Gear = 'low' | 'normal' | 'full';
export type Effort = 'auto' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface Settings {
  onboarded: boolean;
  /** Last wizard step reached, so closing the app mid-setup never loses progress. */
  wizardStep: number;
  skin: Skin;
  theme: 'system' | 'light' | 'dark';
  language: 'en-US' | 'en-GB';
  mode: Mode;
  about: string;
  format: FormatPref;
  /** null means Hermes decides. */
  postsPerWeek: number | null;
  videoMinutes: number | null;
  shortSeconds: number | null;
  madeForKids: boolean;
  /** Claude may use real footage from the internet. */
  footage: boolean;
  /** `free` is only what its licence lets anyone reuse and earn money with. `any` is everything, and the owner answers for it. */
  footageFrom: 'free' | 'any';
  footageAmount: 'little' | 'some' | 'lots';
  /** Worked into the look of the video, or shown as it came. */
  footageLook: 'edited' | 'plain';
  footageSound: boolean;
  /** Who made the footage: named nowhere, in one line, with title and licence, or in the picture too. */
  footageCredit: 'none' | 'short' | 'full' | 'screen';
  /** Hide comments that do not belong under the videos. */
  moderateComments: boolean;
  commentRules: CommentRules;
  model: 'opus' | 'sonnet';
  launchAtLogin: boolean;
  /** Use the graphics card for rendering, encoding and the interface. */
  hardwareAcceleration: boolean;
  paused: boolean;
  autoSuggested: boolean;
  view: View;
  /** Whether the theme's background moves. */
  liveBackground: boolean;
  /** Liquid glass: panels that let the background through and bend it at their edges. */
  glass: boolean;
  /** How see-through the glass is, from 0 to 100. */
  glassClear: number;
  showcase: 'newest' | 'viral';
  autoUpdate: boolean;
  /** Which AI does Claude Code's work. */
  provider: ProviderId;
  hermesProvider: ProviderId | 'same';
  /** Take over while the first choice is at its limit or does not answer. The first of them that can work does. */
  backups: ProviderId[];
  /** The owner's pick per provider. Missing means Hydrogen chooses. */
  models: Record<string, string>;
  /** The owner's pick for single tasks, per provider. Missing means Hydrogen chooses. */
  taskModels: Record<string, Partial<Record<Task, string>>>;
  effort: Effort;
  /** How many specialists work on one video at the same time. null means Hydrogen decides from the computer. */
  agents: number | null;
  /** Put the computer to sleep when there is nothing to do, and wake it when there is. */
  powerControl: boolean;
  /** Sleep even when another program asks Windows to stay awake. */
  sleepAnyway: boolean;
  /** Take little while the owner uses another app, and as much as it needs while nobody is there. */
  powerPriority: boolean;
  /** Whether the backup AI keeps the computer awake while the first choice is at its limit. */
  backupKeepsAwake: boolean;
  /** What Hermes writes about on its own. Listed with its words in shared/news.ts. */
  tellNeedsYou: boolean;
  tellPlanned: boolean;
  tellUploaded: boolean;
  tellPosted: boolean;
  tellResults: boolean;
  tellSleep: boolean;
  tellWake: boolean;
  tellProblems: boolean;
  tellLimit: boolean;
  tellUpdates: boolean;
  /** The hour of the daily summary, from 0 to 23. null means none. */
  tellDaily: number | null;
}

/** Settings of the app itself. All the others belong to one channel. */
export const APP_SETTINGS = ['skin', 'theme', 'launchAtLogin', 'hardwareAcceleration', 'view', 'liveBackground', 'glass', 'glassClear', 'showcase', 'autoUpdate',
  'provider', 'hermesProvider', 'backups', 'models', 'taskModels', 'effort', 'agents', 'powerControl', 'sleepAnyway', 'powerPriority', 'backupKeepsAwake',
  'tellNeedsYou', 'tellPlanned', 'tellUploaded', 'tellPosted', 'tellResults', 'tellSleep', 'tellWake', 'tellProblems', 'tellLimit', 'tellUpdates', 'tellDaily'] as const satisfies readonly (keyof Settings)[];

export const DEFAULT_SETTINGS: Settings = {
  onboarded: false,
  wizardStep: 0,
  skin: 'hydrogen',
  theme: 'system',
  language: 'en-US',
  mode: 'manual',
  about: '',
  format: 'auto',
  postsPerWeek: null,
  videoMinutes: null,
  shortSeconds: null,
  madeForKids: false,
  footage: true,
  footageFrom: 'free',
  footageAmount: 'some',
  footageLook: 'edited',
  footageSound: false,
  footageCredit: 'full',
  moderateComments: true,
  commentRules: 'abuse',
  model: 'opus',
  launchAtLogin: true,
  hardwareAcceleration: true,
  paused: false,
  autoSuggested: false,
  view: 'simple',
  liveBackground: true,
  glass: false,
  glassClear: 50,
  showcase: 'newest',
  autoUpdate: true,
  provider: 'claude',
  hermesProvider: 'same',
  backups: [],
  models: {},
  taskModels: {},
  effort: 'auto',
  agents: null,
  powerControl: false,
  sleepAnyway: false,
  powerPriority: true,
  backupKeepsAwake: true,
  tellNeedsYou: true,
  tellPlanned: false,
  tellUploaded: false,
  tellPosted: true,
  tellResults: false,
  tellSleep: true,
  tellWake: true,
  tellProblems: true,
  tellLimit: false,
  tellUpdates: false,
  tellDaily: null,
};

/**
 * planned → producing → describing → (awaiting_approval) → publishing → scheduled → published
 * A single video ends differently: awaiting_approval → finished, once the owner has it.
 * Side exits: failed, discarded.
 */
export type VideoStatus =
  | 'planned' | 'producing' | 'describing' | 'awaiting_approval'
  | 'publishing' | 'scheduled' | 'published' | 'finished' | 'failed' | 'discarded';

/** A file the owner gave for a single video. `file` is its name in the folder media. */
export interface MediaFile { file: string; kind: 'picture' | 'video' | 'sound'; bytes: number; seconds: number | null; width: number | null; height: number | null; /** A clip with its own sound. */ sound: boolean }
/** What the owner ordered: one video that belongs to no channel. */
export interface Order {
  about: string;
  format: Format;
  /** null means Hermes decides. */
  seconds: number | null;
  narration: boolean;
  media: MediaFile[];
  /** What the owner says about using those files. */
  use: string;
  /** Programs that must not work on it, by id. */
  without: string[];
}
export const EMPTY_ORDER: Order = { about: '', format: 'video', seconds: null, narration: true, media: [], use: '', without: [] };
/** The programs that can make a picture. A video needs at least one of them. */
export const PICTURE_PROGRAMS = ['blender', 'effectcraft', 'anicraft'];
/** Programs that need not be installed for an order. FilmCraft also speaks the narration, so it has to be there for that even when it may not edit. */
export const notNeeded = (o: Pick<Order, 'without' | 'narration'>) => o.without.filter((id) => id !== 'filmcraft' || !o.narration);

export interface Brief {
  title: string;
  format: Format;
  hook: string;
  premise: string;
  beats: string[];
  style: string;
  targetSeconds: number;
  whyItShouldWork: string;
}

export interface Details {
  title: string;
  description: string;
  tags: string[];
  categoryId: string;
  /** YouTube's altered or synthetic content disclosure: only for realistic-looking scenes. */
  realisticSyntheticContent: boolean;
}

/** Something Hermes says about a video, with the frame, measurement or YouTube number it rests on. Ratings from before 1.2 are plain text. */
export interface Point { text: string; proof: string }
export interface Critique {
  score: number;
  strengths: (string | Point)[];
  improvements: (string | Point)[];
  /** `results` once YouTube's numbers were part of it. */
  basis?: 'frames' | 'results';
}
/** How real footage may be used. */
export type FootageRules = Pick<Settings, 'footageFrom' | 'footageAmount' | 'footageLook' | 'footageSound' | 'footageCredit'>;
export const pointText = (p: string | Point) => (typeof p === 'string' ? p : p.text);

/** What a specialist does. Each Claude of the team has one of these and does nothing else. */
export type Role = 'voice' | 'model' | 'scene' | 'sound' | 'thumbnail';
/** One piece of a video, made by one specialist. */
export interface Piece {
  id: string; role: Role; name: string; task: string;
  /** Length of a scene. 0 for everything else. */
  seconds: number;
  /** What a scene is made in. Missing in videos begun before 1.4, which used Blender. */
  app?: 'blender' | 'effectcraft' | 'anicraft';
  /** Pieces that have to be there before this one can start. */
  needs: string[];
  /** `ready` is finished or failed, and waits for the supervisor to look at it. */
  state: 'waiting' | 'working' | 'ready' | 'done' | 'missing';
  sessionId: string | null; via: ProviderId | null;
  /** What the specialist told the supervisor at the end. */
  report?: string;
  /** Why it did not work out. */
  problem?: string;
  /** What the supervisor wants changed. */
  note?: string;
  /** Sent back once. It does not happen twice. */
  returned?: boolean;
}
/** A sentence of the narration, and when it starts within its scene. */
export interface Line { scene: string; at: number; text: string }
/** How far the making of a video is. Saved after every step, so a restart picks up here. */
export interface Making {
  /** `scenes` is the time when the specialists work. */
  step: 'plan' | 'scenes' | 'assemble' | 'revise' | 'inspect' | 'done';
  pieces: Piece[];
  lines?: Line[];
  /** From before 1.3, when there were only scenes. */
  scenes?: Pick<Piece, 'id' | 'name' | 'task' | 'seconds' | 'state' | 'sessionId' | 'via'>[];
  /** What Hermes said at the inspection, once it happened. */
  inspection: { verdict: 'publish' | 'fix'; note: string; problems: string[] } | null;
  /** The current step was already started once. */
  begun?: boolean;
  /** Made with the revision and the inspection. Missing for videos begun before 1.2. */
  team?: boolean;
  /** How many may work at the same time. */
  size?: number;
  /** The supervisor has prepared the video. */
  led?: boolean;
}

export interface Metrics {
  views: number;
  likes: number;
  comments: number;
  minutesWatched?: number;
  averageViewPercentage?: number;
  averageViewDuration?: number;
  subscribersGained?: number;
  impressions?: number;
  clickRate?: number;
  revenue?: number;
}

export interface Video {
  id: string;
  status: VideoStatus;
  format: Format;
  title: string;
  brief: Brief;
  details: Details | null;
  critique: Critique | null;
  dir: string;
  sessionId: string | null;
  /** Whose conversation `sessionId` is. A conversation cannot move to another AI. */
  via?: ProviderId;
  making?: Making;
  /** Set for a single video, which has no channel. */
  order?: Order;
  /** Kept models that were handed to Claude for this video. */
  kept?: string[];
  /** The channels whose feel it was planned with. */
  references?: string[];
  feedback: string | null;
  youtubeId: string | null;
  uploadUrl: string | null;
  publishAt: number | null;
  publishedAt: number | null;
  /** Learning checkpoints (in hours after publishing) already reviewed. */
  reviewed: number[];
  attempts: number;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface Lesson { id: number; at: number; text: string; evidence: string; videoId: string | null }

export type NoticeAction =
  | { type: 'open-url'; label: string; url: string }
  | { type: 'review'; label: string; videoId: string }
  | { type: 'set-mode'; label: string; mode: Mode }
  | { type: 'connect-youtube'; label: string }
  | { type: 'connect-claude'; label: string }
  | { type: 'connect-ai'; label: string }
  | { type: 'resume'; label: string };

export interface Notice {
  id: number; at: number; kind: 'decision' | 'action' | 'info';
  title: string; body: string; action: NoticeAction | null; read: boolean;
}

export interface Activity { id: number; at: number; videoId: string | null; actor: 'hermes' | 'claude' | 'hydrogen'; text: string }

export interface Channel {
  id: string; title: string; description: string; avatar: string; subscribers: number; views: number; videoCount: number;
}

export interface ChannelDay { date: string; views: number; minutes: number; subscribers: number; revenue: number | null }

export interface Strategy { postsPerWeek: number; bestHour: number; focus: string; formatMix: string }

export interface ToolStatus { id: string; name: string; state: 'missing' | 'installing' | 'ready' | 'error'; detail: string; progress?: number }

export interface Hardware { encoder: string; encoderName: string; gpuEncoding: boolean; renderer: string; gpuRendering: boolean }

export interface EngineStatus {
  phase: 'idle' | 'planning' | 'producing' | 'describing' | 'publishing' | 'learning' | 'waiting' | 'paused' | 'setup';
  text: string;
  until: number | null;
}

/** An idea from the owner that steers what Hermes plans next. */
export interface Nudge {
  id: string; at: number; text: string;
  /** Videos planned with it so far. */
  videoIds: string[];
  /** After this many videos it has done its work. null keeps it for the whole channel. */
  videos?: number | null;
  /** What another channel that the nudge names looks like, once Hydrogen has looked. */
  reference?: string;
}
/** What a nudge lasts when nothing else is chosen. Nudges from before 1.2 have no number of their own. */
export const NUDGE_VIDEOS = 3;
export const NUDGE_LENGTHS: (number | null)[] = [1, 3, 10, 25, null];
export const nudgeLength = (n: Nudge) => (n.videos === undefined ? NUDGE_VIDEOS : n.videos);

/** Another channel whose feel the owner wants for this one. It counts for every video until it is removed. */
export interface Reference {
  /** YouTube's own id of the channel. */
  id: string; at: number; title: string; avatar: string;
  /** What Hydrogen learned about it, once it has looked. `looks` is empty when the AI at work cannot see pictures. */
  feel?: { looks: string; length: string; titles: string[] };
  /** Why the last look did not work out, and when that was. */
  problem?: { at: number; text: string };
}
export const MAX_REFERENCES = 6;

/** Something Hermes decided is good enough to use again: a character, a set, a prop, a piece of music. */
export interface Kept { id: string; name: string; about: string; files: string[]; bytes: number; from: string; at: number; uses: number }

export type StepId = 'idea' | 'scenes' | 'animation' | 'sound' | 'edit' | 'revision' | 'inspection' | 'title' | 'approval' | 'upload' | 'learn';
export interface VideoStep {
  id: StepId; name: string; who: 'hermes' | 'claude' | 'hydrogen' | 'you';
  state: 'waiting' | 'active' | 'done';
  /** 0 to 100. */
  percent: number;
  /** True when it is worked out from time or typical amounts, and not counted. */
  estimate: boolean;
  detail: string;
  log: { at: number; text: string }[];
}
/** Someone on the team, as the window shows them. The supervisor has no role of its own. */
export interface CrewMember { id: string; role: Role | 'supervisor'; name: string; state: Piece['state']; text: string }
/** How far the video in progress is. */
export interface VideoProgress { /** Who is on it, the supervisor first. Empty when one Claude makes it alone. */ crew: CrewMember[]; videoId: string | null; title: string; percent: number; estimate: boolean; steps: VideoStep[]; /** Milliseconds of work left. */ left: number | null;
  /** Milliseconds worked on it so far, without pauses and limits, and if that clock is running. */
  spent: number | null; running: boolean;
  /** How many earlier videos the time left is based on. */
  known: number;
  /** The programs that were used for it, most used first. */
  tools: { id: string; times: number }[];
}

export interface ChannelTab { id: string; /** One video without a channel. */ single: boolean; title: string; avatar: string; onboarded: boolean; phase: EngineStatus['phase']; attention: boolean; percent: number | null }

/** Something Hydrogen talks to. Craft apps use their own id. */
export type NodeId = 'hydrogen' | 'claude' | 'hermes' | 'youtube' | 'analytics' | 'github' | 'files' | 'blender' | 'ytdlp' | 'ffmpeg' | (string & {});
export interface LiveCall { id: number; at: number; from: NodeId; to: NodeId; text: string; channelId: string | null; ms: number | null; ok: boolean | null }
export interface Live {
  startedAt: number;
  /** `role` is set for a specialist, who is only there while it works. */
  nodes: { id: NodeId; name: string; ready: boolean; role?: Role; calls: number; failed: number; averageMs: number | null; last: { at: number; text: string } | null }[];
  /** Calls that have not ended yet. */
  active: LiveCall[];
  /** Newest first. */
  recent: LiveCall[];
}

export interface SystemStats { cpu: number; memoryUsed: number; memoryTotal: number; diskFree: number; diskTotal: number; programs: number; cores: number }

export interface UpdateStatus {
  version: string;
  phase: 'off' | 'idle' | 'checking' | 'downloading' | 'ready' | 'error';
  next: string | null; progress: number; checkedAt: number | null; message: string;
}

/** What a hidden comment is. */
export const COMMENT_KINDS = ['scam', 'spam', 'abuse', 'rude'] as const;
export type CommentKind = (typeof COMMENT_KINDS)[number];
/** How much is hidden. Each choice covers the ones before it. */
export type CommentRules = 'spam' | 'abuse' | 'strict';
export interface HiddenComment {
  id: string; videoId: string; author: string; text: string; at: number; hiddenAt: number; kind: CommentKind;
  /** The words of the comment that led to it. */
  proof: string;
  /** `public` when the owner let it back in, `failed` when YouTube did not hide it. */
  state: 'hidden' | 'public' | 'failed';
}
export interface CommentCare { busy: boolean; checkedAt: number | null; /** Comments read so far. */ read: number; /** Why new comments have to wait. */ problem: string | null; /** Newest first. */ hidden: HiddenComment[] }

/** A video that is live on the channel, whether Hydrogen made it or not. */
export interface LibraryItem {
  youtubeId: string;
  /** Set when Hydrogen made it. */
  videoId: string | null;
  title: string; format: Format; publishedAt: number; seconds: number; thumbnail: string;
  metrics: Metrics;
  history: { at: number; views: number }[];
  viewsPerHour: number;
  /** Measured between two recent readings, or the average since it was published. */
  recent: boolean;
  /** Likes and comments for every 100 views. */
  engagement: number | null;
  /** Views compared with the channel's middle video of the same format. */
  timesUsual: number | null;
  /** 0 to 100, Hydrogen's own comparison with the rest of the channel. */
  score: number | null;
}

/** An AI that can do the work, as the window shows it. */
export interface ProviderView {
  id: ProviderId; name: string; note: string;
  kind: 'subscription' | 'free' | 'local' | 'key' | 'custom';
  needsKey: boolean; hasKey: boolean; canGetKey: boolean;
  /** What the owner has to know before choosing it. */
  warning?: string;
  /** Only for the custom address and local programs. */
  url: string | null;
  ready: boolean;
  /** The model in use, and the ones to choose from. */
  model: string | null; models: string[];
  /** From Hydrogen's own check: can the model see pictures? null before the check. */
  sees: boolean | null;
  /** The model for each task that can have its own. `chosen` is the owner's pick, null means automatic. */
  tasks: { task: Task; model: string; chosen: string | null }[];
  limitedUntil: number | null;
  /** It rests until then for another reason than a usage limit, because it does not answer for example. */
  down: boolean;
}

export type ChatPlatform = 'telegram' | 'discord' | 'slack';
export interface Messaging { platform: ChatPlatform | null; phase: 'off' | 'starting' | 'pairing' | 'on' | 'error'; /** To send to the bot, so it knows who the owner is. */ code: string | null; to: string | null; /** Opens the bot with the code already filled in, where that is possible. */ link: string | null; message: string }

export interface PowerStatus {
  /** Why this computer cannot be controlled, or null. */
  problem: string | null;
  /** Windows is set to ignore wake-up times. */
  wakeBlocked: boolean;
  /** Counting down to sleep. */
  sleepAt: number | null;
  /** When the work goes on, if the computer went to sleep now. */
  wakeAt: number | null;
  /** When another program last kept the computer from sleeping, or null when it has slept since. In the background it only delays sleep. */
  held: { at: number; background: boolean } | null;
}

export type VideoWithMetrics = Video & { metrics: Metrics | null };

export interface Snapshot {
  channelId: string;
  /** Added next to the first one, so the steps about the app itself are skipped in setup. */
  extraChannel: boolean;
  /** What was ordered, when the tab on screen is a single video and not a channel. */
  single: Order | null;
  channels: ChannelTab[];
  nudges: Nudge[];
  references: Reference[];
  comments: CommentCare;
  progress: VideoProgress | null;
  showcase: { newest: VideoWithMetrics | null; viral: VideoWithMetrics | null };
  live: Live;
  update: UpdateStatus;
  settings: Settings;
  engine: EngineStatus;
  claude: { installed: boolean; signedIn: boolean; email: string | null; plan: string | null; signInUrl: string | null };
  hermes: { installed: boolean };
  providers: ProviderView[];
  /** Which AI does the work right now. Differs from the first choice while the backup stands in. */
  using: { claude: ProviderId | null; hermes: ProviderId | null };
  messaging: Messaging;
  power: PowerStatus;
  /** `works` is false where power priority is not available. */
  gear: { now: Gear; works: boolean };
  kept: Kept[];
  /** The look every video keeps, as Hermes wrote it down. */
  style: string | null;
  youtube: { hasClient: boolean; connected: boolean; channel: Channel | null; needsReconnect: boolean };
  tools: ToolStatus[];
  hardware: Hardware | null;
  videos: VideoWithMetrics[];
  days: ChannelDay[];
  lessons: Lesson[];
  notices: Notice[];
  activity: Activity[];
  strategy: Strategy | null;
}
