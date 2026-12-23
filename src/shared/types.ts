export type Mode = 'manual' | 'auto';
export type Format = 'video' | 'short';
export type FormatPref = 'auto' | 'video' | 'short' | 'both';
export type Accent = 'blue' | 'violet' | 'teal' | 'rose' | 'amber' | 'graphite';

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
}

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

export interface Snapshot {
  settings: Settings;
  engine: EngineStatus;
  claude: { installed: boolean; signedIn: boolean; email: string | null; plan: string | null; signInUrl: string | null };
  hermes: { installed: boolean };
  youtube: { hasClient: boolean; connected: boolean; channel: Channel | null; needsReconnect: boolean };
  tools: ToolStatus[];
  hardware: Hardware | null;
  videos: (Video & { metrics: Metrics | null })[];
  days: ChannelDay[];
  lessons: Lesson[];
  notices: Notice[];
  activity: Activity[];
  strategy: Strategy | null;
}
