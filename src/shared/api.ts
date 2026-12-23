import type { Mode, Settings, Snapshot, SystemStats, LibraryItem } from './types';

export interface IdentityDraft { name: string; description: string; keywords: string[]; avatarSvg: string; bannerSvg: string }
export type Link = 'google-apis' | 'google-audience' | 'google-client' | 'create-channel' | 'channel-studio' | 'claude-usage';

/** Everything the window can ask the app to do. */
export interface Api {
  state(): Promise<Snapshot>;
  settings(patch: Partial<Settings>): Promise<void>;
  claudeSignIn(): Promise<void>;
  claudeCode(code: string): Promise<void>;
  claudeCancel(): Promise<void>;
  googleClient(json: string): Promise<void>;
  youtubeConnect(): Promise<void>;
  youtubeCancel(): Promise<void>;
  youtubeDisconnect(): Promise<void>;
  youtubeCheck(): Promise<void>;
  identityDraft(about: string): Promise<IdentityDraft>;
  /** Saves a picture as a data address, for upload or for the owner to use on YouTube. */
  identityPicture(kind: 'avatar' | 'banner', data: string): Promise<void>;
  identityApply(d: { name: string; description: string; keywords: string[]; banner: boolean; avatar: boolean }): Promise<{ finishOnYouTube: boolean }>;
  finishOnYouTube(name: string): Promise<void>;
  installStudio(): Promise<{ failed: string[] }>;
  finish(): Promise<void>;
  mode(mode: Mode): Promise<void>;
  pause(paused: boolean): Promise<void>;
  approve(id: string, title: string, description: string): Promise<void>;
  change(id: string, feedback: string): Promise<void>;
  discard(id: string): Promise<void>;
  noticesRead(): Promise<void>;
  refresh(): Promise<void>;
  link(link: Link): Promise<void>;
  openUrl(url: string): Promise<void>;
  showFiles(id: string): Promise<void>;
  channelAdd(): Promise<void>;
  channelSelect(id: string): Promise<void>;
  /** Stops the channel and takes it off the list. Its files and memory stay on the computer. */
  channelRemove(id: string): Promise<void>;
  /** Everything live on the channel. With `fresh`, asks YouTube first, at most every ten minutes. */
  library(fresh: boolean): Promise<LibraryItem[]>;
  nudge(text: string): Promise<void>;
  nudgeRemove(id: string): Promise<void>;
  system(): Promise<SystemStats>;
  updateCheck(): Promise<void>;
  updateInstall(): Promise<void>;
}

export const API_NAMES = [
  'state', 'settings', 'claudeSignIn', 'claudeCode', 'claudeCancel', 'googleClient', 'youtubeConnect', 'youtubeCancel', 'youtubeDisconnect', 'youtubeCheck',
  'identityDraft', 'identityPicture', 'identityApply', 'finishOnYouTube', 'installStudio', 'finish', 'mode', 'pause', 'approve', 'change', 'discard', 'noticesRead',
  'refresh', 'link', 'openUrl', 'showFiles', 'channelAdd', 'channelSelect', 'channelRemove', 'library', 'nudge', 'nudgeRemove', 'system', 'updateCheck', 'updateInstall',
] as const satisfies readonly (keyof Api)[];
