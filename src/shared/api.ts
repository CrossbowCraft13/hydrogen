import type { ChatPlatform, LibraryItem, Mode, Order, ProviderId, Settings, Snapshot, SystemStats, Task } from './types';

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
  /** Opens the questions for one video without a channel. */
  singleAdd(): Promise<void>;
  singleOrder(patch: Partial<Omit<Order, 'media'>>): Promise<void>;
  /** Asks for files and copies them, so the originals are never touched. */
  singleMedia(): Promise<void>;
  singleMediaRemove(file: string): Promise<void>;
  singleStart(): Promise<void>;
  singleRetry(id: string): Promise<void>;
  /** Deletes a single video with all its files. */
  singleRemove(id: string): Promise<void>;
  /** Saves the finished video where the owner chooses. Returns the place, or null when they changed their mind. */
  download(id: string): Promise<string | null>;
  /** Everything live on the channel. With `fresh`, asks YouTube first, at most every ten minutes. */
  library(fresh: boolean): Promise<LibraryItem[]>;
  /** Takes a published video off YouTube for good. Only ever called by the owner's own click. */
  libraryDelete(youtubeId: string): Promise<void>;
  /** `videos` is how many plans it steers. null is every video from now on. */
  nudge(text: string, videos: number | null): Promise<void>;
  nudgeRemove(id: string): Promise<void>;
  /** Adds every channel in a pasted text. Returns the parts that are not a channel, or that YouTube does not know. */
  referenceAdd(text: string): Promise<{ missed: string[] }>;
  referenceRemove(id: string): Promise<void>;
  /** Looks at the new comments now. */
  commentsCheck(): Promise<void>;
  /** Lets everyone see a hidden comment again. */
  commentShow(id: string): Promise<void>;
  /** Takes a hidden comment off YouTube for good. Only ever called by the owner's own click. */
  commentRemove(id: string): Promise<void>;
  system(): Promise<SystemStats>;
  updateCheck(): Promise<void>;
  updateInstall(): Promise<void>;
  /** Saves a key or address and tries the AI once. Nothing is kept when it does not work. */
  providerConnect(id: ProviderId, key: string, url: string): Promise<void>;
  providerForget(id: ProviderId): Promise<void>;
  /** Tries the chosen or automatic model again. */
  providerCheck(id: ProviderId, model: string | null): Promise<void>;
  /** The model for one task. null lets Hydrogen choose. */
  providerTask(id: ProviderId, task: Task, model: string | null): Promise<void>;
  providerKeyPage(id: ProviderId): Promise<void>;
  /** Sets Hermes up when the owner works without a Claude plan. */
  agentsSetUp(): Promise<void>;
  messagingConnect(platform: ChatPlatform, token: string, extra: string): Promise<void>;
  messagingHelp(platform: ChatPlatform): Promise<void>;
  messagingTest(): Promise<void>;
  messagingDisconnect(): Promise<void>;
  /** Lets Windows wake the computer at a set time. */
  powerAllowWake(): Promise<void>;
  stayAwake(): Promise<void>;
  keptRemove(id: string): Promise<void>;
  styleSet(text: string): Promise<void>;
}

export const API_NAMES = [
  'state', 'settings', 'claudeSignIn', 'claudeCode', 'claudeCancel', 'googleClient', 'youtubeConnect', 'youtubeCancel', 'youtubeDisconnect', 'youtubeCheck',
  'identityDraft', 'identityPicture', 'identityApply', 'finishOnYouTube', 'installStudio', 'finish', 'mode', 'pause', 'approve', 'change', 'discard', 'noticesRead',
  'refresh', 'link', 'openUrl', 'showFiles', 'channelAdd', 'channelSelect', 'channelRemove', 'singleAdd', 'singleOrder', 'singleMedia', 'singleMediaRemove', 'singleStart', 'singleRetry', 'singleRemove', 'download', 'library', 'libraryDelete', 'nudge', 'nudgeRemove', 'referenceAdd', 'referenceRemove', 'commentsCheck', 'commentShow', 'commentRemove', 'system', 'updateCheck', 'updateInstall',
  'providerConnect', 'providerForget', 'providerCheck', 'providerTask', 'providerKeyPage', 'agentsSetUp', 'messagingConnect', 'messagingHelp', 'messagingTest', 'messagingDisconnect',
  'powerAllowWake', 'stayAwake', 'keptRemove', 'styleSet',
] as const satisfies readonly (keyof Api)[];
