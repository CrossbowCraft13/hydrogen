export type Mode = 'manual' | 'auto';
export type Format = 'video' | 'short';
export type FormatPref = 'auto' | 'video' | 'short' | 'both';
export type Accent = 'blue' | 'violet' | 'teal' | 'rose' | 'amber' | 'graphite' | 'aurora' | 'sunset' | 'ocean' | 'orchid' | 'ember' | 'neon';
export type Background = 'plain' | 'glow' | 'shapes' | 'dots' | 'neon' | 'aurora' | 'orbits' | 'stars';
export type View = 'simple' | 'advanced';

export interface Settings {
  onboarded: boolean;
  /** Last wizard step reached, so closing the app mid-setup never loses progress. */
  wizardStep: number;
  accent: Accent;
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
  model: 'opus' | 'sonnet';
  launchAtLogin: boolean;
  /** Use the graphics card for rendering, encoding and the interface. */
  hardwareAcceleration: boolean;
  paused: boolean;
  autoSuggested: boolean;
  view: View;
  background: Background;
  showcase: 'newest' | 'viral';
  autoUpdate: boolean;
}

/** Settings of the app itself. All the others belong to one channel. */
export const APP_SETTINGS = ['accent', 'theme', 'launchAtLogin', 'hardwareAcceleration', 'view', 'background', 'showcase', 'autoUpdate'] as const satisfies readonly (keyof Settings)[];

export const DEFAULT_SETTINGS: Settings = {
  onboarded: false,
  wizardStep: 0,
  accent: 'blue',
  theme: 'system',
  language: 'en-US',
  mode: 'manual',
  about: '',
  format: 'auto',
  postsPerWeek: null,
  videoMinutes: null,
  shortSeconds: null,
  madeForKids: false,
  model: 'opus',
  launchAtLogin: true,
  hardwareAcceleration: true,
  paused: false,
  autoSuggested: false,
  view: 'simple',
  background: 'plain',
  showcase: 'newest',
  autoUpdate: true,
};

/**
 * planned → producing → describing → (awaiting_approval) → publishing → scheduled → published
 * Side exits: failed, discarded.
 */
export type VideoStatus =
  | 'planned' | 'producing' | 'describing' | 'awaiting_approval'
  | 'publishing' | 'scheduled' | 'published' | 'failed' | 'discarded';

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

export interface Critique {
  score: number;
  strengths: string[];
  improvements: string[];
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
export interface Nudge { id: string; at: number; text: string; /** Videos planned with it so far. */ videoIds: string[] }
/** After this many videos a nudge has done its work. */
export const NUDGE_VIDEOS = 3;

export type StepId = 'idea' | 'scenes' | 'animation' | 'sound' | 'edit' | 'title' | 'approval' | 'upload' | 'learn';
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
/** How far the video in progress is. */
export interface VideoProgress { videoId: string | null; title: string; percent: number; estimate: boolean; steps: VideoStep[] }

export interface ChannelTab { id: string; title: string; avatar: string; onboarded: boolean; phase: EngineStatus['phase']; attention: boolean; percent: number | null }

/** Something Hydrogen talks to. Craft apps use their own id. */
export type NodeId = 'hydrogen' | 'claude' | 'hermes' | 'youtube' | 'analytics' | 'github' | 'files' | 'blender' | 'ffmpeg' | (string & {});
export interface LiveCall { id: number; at: number; from: NodeId; to: NodeId; text: string; channelId: string | null; ms: number | null; ok: boolean | null }
export interface Live {
  startedAt: number;
  nodes: { id: NodeId; name: string; ready: boolean; calls: number; failed: number; averageMs: number | null; last: { at: number; text: string } | null }[];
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

export type VideoWithMetrics = Video & { metrics: Metrics | null };

export interface Snapshot {
  channelId: string;
  /** Added next to the first one, so the steps about the app itself are skipped in setup. */
  extraChannel: boolean;
  channels: ChannelTab[];
  nudges: Nudge[];
  progress: VideoProgress | null;
  showcase: { newest: VideoWithMetrics | null; viral: VideoWithMetrics | null };
  live: Live;
  update: UpdateStatus;
  settings: Settings;
  engine: EngineStatus;
  claude: { installed: boolean; signedIn: boolean; email: string | null; plan: string | null; signInUrl: string | null };
  hermes: { installed: boolean };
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
