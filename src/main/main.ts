import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, Notification, powerMonitor, powerSaveBlocker, protocol, safeStorage, screen, shell, Tray } from 'electron';
import { autoUpdater } from 'electron-updater';
import { createReadStream, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statfsSync, statSync, writeFileSync } from 'node:fs';
import { cpus, freemem, totalmem, uptime } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { Api, Link } from '../shared/api';
import { APP_SETTINGS, DEFAULT_SETTINGS, EMPTY_ORDER, notNeeded, type Channel, type Hardware, type NodeId, type Order, Role, type Notice, type Settings, type Snapshot, type Video, type VideoWithMetrics } from '../shared/types';
import { Claude, type ClaudeAccount } from './agents/claude';
import { Hermes } from './agents/hermes';
import { identityPrompt, IdentitySchema } from './agents/prompts';
import { clock, type Said } from './agents/talk';
import { Chat } from './chat';
import { Moderator } from './comments';
import { Db } from './db';
import { Engine } from './engine';
import { Gears, paceOf } from './gear';
import { KeptLibrary } from './keep';
import { forgetPost, postTitle, readLibrary, refreshLibrary } from './library';
import { crewNode, LiveLog, watchClaude, watchHermes, watchYouTube } from './live';
import { renderRoom, teamSize } from './maker';
import { CHAT_HELP, CHAT_NAMES, Messenger, type News, type Saved as SavedChat } from './messenger';
import { answered, fileName, MEDIA_TYPES, saveCopy, takeMedia, unready } from './order';
import { Power, windowsPower } from './power';
import { govern, killAll, running } from './proc';
import { ProgressMeter } from './progress';
import { TASKS } from '../shared/tasks';
import { preset } from './providers/presets';
import { Gateway } from './providers/gateway';
import { Router } from './providers/router';
import { addReferences } from './references';
import { FIRST, Registry } from './registry';
import { dailySummary, newsOf, Reporter } from './reports';
import { findHardware } from './studio/hardware';
import { isTight } from './studio/room';
import { Tools } from './tools';
import { Updater } from './updater';
import { windowsNative, type Native } from './windows';
import { GOOGLE, parseClient, ReconnectError, YouTube, type GoogleClient, type Tokens } from './youtube';

// Automated tests point the app at stand-in services. Nothing here is read in normal use.
const test = process.env.HYDROGEN_TEST ? JSON.parse(process.env.HYDROGEN_TEST) as {
  home: string; google?: typeof GOOGLE; claudeEnv?: Record<string, string>; hermesEnv?: Record<string, string>; hermesReady?: boolean; browser?: boolean; updates?: string;
  /** Stand-in for a messaging service, and a wish to see what power control would do. */
  chat?: Record<string, unknown>; power?: boolean;
} : null;
if (test) app.setPath('userData', test.home);

const WIN = process.platform === 'win32';
const res = app.isPackaged ? join(process.resourcesPath, 'app-resources') : join(app.getAppPath(), 'resources');
mkdirSync(app.getPath('userData'), { recursive: true });
/** Written out in full: Claude Code treats a short Windows name such as RUNNER~1 as a different folder. */
const root = realpathSync.native(app.getPath('userData'));
mkdirSync(root, { recursive: true });

protocol.registerSchemesAsPrivileged([{ scheme: 'media', privileges: { stream: true, supportFetchAPI: true, secure: true } }]);
if (!app.requestSingleInstanceLock()) app.exit(0);

/** The first channel's database. The app's own settings, the channel list and the Google key are here too. */
const appDb = new Db(join(root, 'hydrogen.db'));
const registry = new Registry(root, appDb);
if (!appDb.settings().hardwareAcceleration) app.disableHardwareAcceleration();

// Secrets: encrypted by Windows for this user account.

/** Test runs on Linux have no system keyring. Windows always encrypts with the signed-in user's key. */
if (process.env.HYDROGEN_TEST && process.platform === 'linux') void app.whenReady().then(() => safeStorage.setUsePlainTextEncryption(true));
function seal(db: Db, key: string, value: unknown) {
  if (value === null) { db.set(key, null); return; }
  if (!safeStorage.isEncryptionAvailable()) throw new Error('This computer cannot store the sign-in safely.');
  db.set(key, safeStorage.encryptString(JSON.stringify(value)).toString('base64'));
}
function unseal<T>(db: Db, key: string): T | null {
  const v = db.get<string>(key);
  if (!v) return null;
  try { return JSON.parse(safeStorage.decryptString(Buffer.from(v, 'base64'))) as T; } catch { return null; }
}
const bundledClient = (): GoogleClient | null => {
  const f = join(res, 'google-client.json');
  return existsSync(f) ? parseClient(readFileSync(f, 'utf8')) : null;
};

// Services

const tools = new Tools(join(root, 'programs'), JSON.parse(readFileSync(join(res, 'craft.json'), 'utf8')), () => changed());
const claude = new Claude(tools.claude, { command: process.execPath, args: [join(__dirname, 'studio-mcp.cjs')], env: { ELECTRON_RUN_AS_NODE: '1' } }, test?.claudeEnv);
const live = new LiveLog(() => changed());
/** Which AI does the work. The Claude plan is Claude Code's own; keys for the others are encrypted like every other sign-in. */
const gateway = new Gateway(join(root, 'programs'), join(root, 'deepai'));
const router = new Router({
  settings: () => appDb.settings(), get: (k) => appDb.get(k), set: (k, v) => appDb.set(k, v), secret: (k) => unseal<string>(appDb, k), setSecret: (k, v) => seal(appDb, k, v),
  claudeReady: () => account.signedIn, changed: () => changed(), gateway: () => gateway.start(),
});
/** Blender and the studio tools read here how much of the computer to take. */
const GEAR_FILE = join(root, 'gear');
const memoryGb = totalmem() / 1024 ** 3;
const googleClient = () => unseal<GoogleClient>(appDb, 'googleClient') ?? bundledClient();
let account: ClaudeAccount = { signedIn: false, email: null, plan: null };
let hardware: (Hardware & { encoders: string[] }) | null = null;
let looking: { key: string; found: ReturnType<typeof findHardware> } | null = null;
let signIn: ReturnType<Claude['signIn']> | null = null;
let signInUrl: string | null = null;

const media = () => {
  const dir = app.isPackaged ? join(process.resourcesPath, 'ffmpeg') : join(app.getAppPath(), 'vendor', 'ffmpeg');
  const file = (n: string) => { const f = join(dir, n + (WIN ? '.exe' : '')); return existsSync(f) ? f : n; };
  return { ffmpeg: file('ffmpeg'), ffprobe: file('ffprobe') };
};

/** During the setup, the last step installs yt-dlp. After that Hydrogen looks after it, if anybody wants it. */
const freshen = () => { if (!test && slots.some((s) => s.db.settings().onboarded && (s.single || s.db.settings().footage))) void tools.freshYtdlp(); };

async function studio() {
  const s = appDb.settings();
  const key = `${tools.blender()}|${s.hardwareAcceleration}`;
  if (looking?.key !== key) { // Channels that start together share one search.
    const mine = looking = { key, found: findHardware(media().ffmpeg, tools.blender(), s.hardwareAcceleration) };
    mine.found.then((h) => { if (looking === mine) { hardware = h; changed(); } }, () => { if (looking === mine) looking = null; });
  }
  const found = await looking.found;
  return {
    blender: tools.blender(), filmcraft: tools.craftCli('filmcraft'), ytdlp: tools.ytdlp(), media: media(), encoders: found.encoders,
    // Eevee needs a graphics card even when Cycles finds none it supports, so only the switch decides here.
    gpu: s.hardwareAcceleration, craft: (dir: string) => tools.craftServers(dir, media().ffmpeg),
  };
}

// Channels. Each one has its own database, Hermes memory, YouTube sign-in and engine, and they all run at once.
// A single video is the same without the YouTube part: its engine makes one video and stops.

interface Slot { id: string; single: boolean; dir: string; db: Db; hermes: Hermes; kept: KeptLibrary; youtube: YouTube; engine: Engine; comments: Moderator; meter: ProgressMeter; connecting: AbortController | null; hermesSetup: Promise<void> | null; lastNotice: number }

function openSlot(id: string): Slot {
  const dir = registry.dir(id);
  mkdirSync(dir, { recursive: true });
  const db = id === FIRST ? appDb : new Db(join(dir, 'hydrogen.db'));
  const single = registry.isSingle(id);
  // Single videos share one Hermes. A new folder would make it download its own parts again, which takes minutes.
  const hermes = new Hermes(tools.hermes, single ? join(root, 'singles', 'hermes') : join(dir, 'hermes'), tools.claude, test?.hermesEnv);
  const youtube = watchYouTube(new YouTube({ client: googleClient, tokens: () => unseal<Tokens>(db, 'googleTokens'), save: (t) => seal(db, 'googleTokens', t) }, test?.google), live, id, () => ['learning', 'planning'].includes(engine.status().phase));
  const alreadyAsked = (type: string) => db.notices(10).some((n) => !n.read && n.action?.type === type);
  const youtubeLost = () => {
    db.set('youtubeLost', true);
    if (!alreadyAsked('connect-youtube')) db.addNotice('action', 'YouTube is disconnected', 'Google ended the connection. Connect again so videos can be published.', { type: 'connect-youtube', label: 'Connect' });
  };
  const kept = new KeptLibrary(join(dir, 'kept'), db);
  const engine = new Engine({
    ...(single ? { single: { order: () => orderOf(db), media: join(dir, 'media') } } : {}),
    db, router, checkPlan, kept, cores: cpus().length, gear: GEAR_FILE, renders: renderRoom(cpus().length, memoryGb), tight: isTight, team: (via) => teamSize(appDb.settings().agents, via, preset(via.id)?.kind ?? null, cpus().length, memoryGb), hermes: watchHermes(hermes, live, id), claude: watchClaude(claude, live, id), youtube, studio, videosDir: join(dir, 'videos'), kit: join(res, 'hydrogen_kit.py'),
    region: (app.getLocaleCountryCode() || 'US').toUpperCase(),
    channelName: () => db.get<Channel>('channel')?.title ?? 'the channel',
    blocked: () => !tools.claude() ? 'Claude Code is missing' : router.missing() ? router.missing()
      : !tools.hermes() || !db.get('hermesReady') ? 'Hermes is not set up yet'
        : single ? missingFor(orderOf(db))
        : !youtube.connected || !db.get('channel') || db.get('youtubeLost') ? 'YouTube is not connected'
          : !tools.ready ? 'Blender or FilmCraft is missing' : null,
    changed: () => changed(),
    signedOut: () => {
      account.signedIn = false;
      if (!slots.some((s) => s.db.notices(10).some((n) => !n.read && n.action?.type === 'connect-claude'))) db.addNotice('action', 'Claude is signed out', 'Sign in again so work can continue.', { type: 'connect-claude', label: 'Sign in' });
    },
    keyRefused: (id) => {
      if (!slots.some((s) => s.db.notices(10).some((n) => !n.read && n.action?.type === 'connect-ai'))) db.addNotice('action', `${preset(id)?.name ?? 'Your AI'} no longer accepts the key`, 'Paste a new one in the settings so work can continue.', { type: 'connect-ai', label: 'Settings' });
    },
    youtubeLost,
    tell: (key, text) => reporter.say(key, `${slots.length > 1 ? `${db.get<Channel>('channel')?.title ?? 'New channel'}: ` : ''}${text}`),
    limited: (until, backup) => reporter.limit(until, backup),
  });
  const comments = new Moderator({
    db, youtube, claude: watchClaude(claude, live, id), router, checkPlan: () => checkPlan(false), youtubeLost, changed: () => changed(),
    channel: () => { const c = db.get<Channel>('channel'); return c && !single && youtube.connected && !db.get('youtubeLost') && tools.claude() && !router.missing() ? { id: c.id, title: c.title } : null; },
    titleOf: (videoId) => postTitle(db, videoId),
  });
  return { id, single, dir, db, hermes, kept, youtube, engine, comments, meter: new ProgressMeter(db, Date.now, appDb), connecting: null, hermesSetup: null, lastNotice: db.notices(1)[0]?.id ?? 0 };
}

const orderOf = (db: Db): Order => ({ ...EMPTY_ORDER, ...db.get<Order>('order') });
/** What a single video needs and this computer does not have. Programs the owner left out are not missed. */
function missingFor(o: Order): string | null {
  const skip = notNeeded(o);
  if (!skip.includes('blender') ? !tools.blender() : !['effectcraft', 'anicraft'].some((id) => !skip.includes(id) && tools.craftCli(id))) return 'A program that makes the pictures is missing';
  return !skip.includes('filmcraft') && !tools.craftCli('filmcraft') ? 'FilmCraft is missing' : null;
}
/** What a tab is called: the channel, or the single video once it has a title. */
const nameOf = (s: Slot) => (s.single ? s.db.videos()[0]?.title ?? 'New video' : s.db.get<Channel>('channel')?.title ?? 'New channel');
/** The tab on screen is not in the middle of being connected. A half answered order is no reason to hold anything up. */
const settled = () => active().single || active().db.settings().onboarded;

let slots: Slot[] = [];
const active = (): Slot => slots.find((s) => s.id === registry.active()) ?? slots[0];
/** The channel a video belongs to, so a click still lands right after switching channels. */
const owner = (videoId: string): Slot => slots.find((s) => s.db.video(videoId)) ?? active();
const wakeAll = () => { for (const s of slots) s.engine.wake(); };
const WORKING = ['planning', 'producing', 'describing', 'publishing', 'learning'];
const working = (s: Slot) => WORKING.includes(s.engine.status().phase);

/** Finds models for single tasks in the background. Until then, and without a find, the main model does everything. */
const share = (id: string) => router.share(id).catch((e) => console.error('Models for single tasks:', e));

let planAsked: { at: number; answer: Promise<number | null | undefined> } | null = null;
const usesOpus = () => (['lead', 'build'] as const).some((t) => (appDb.settings().taskModels.claude?.[t] ?? (slots.some((s) => s.db.settings().model === 'opus') ? 'opus' : 'sonnet')) === 'opus');
/** Asks how full the owner's Claude plan is. All channels share an answer for a few minutes. */
async function checkPlan(fresh: boolean): Promise<number | null | undefined> {
  if (!account.signedIn) return undefined;
  if (fresh || !planAsked || Date.now() - planAsked.at > 5 * 60_000) planAsked = { at: Date.now(), answer: claude.planUntil(usesOpus() ? 'opus' : 'sonnet') };
  const until = await planAsked.answer;
  if (until && until > Date.now()) router.limited('claude', until);
  return until;
}

/** Lets work go on early when the plan has room again before the time that was given. */
async function planRefreshed() {
  if (!router.limitedUntil('claude') || await checkPlan(true) !== null) return;
  router.clearLimits('claude');
  wakeAll();
}

async function checkClaude() {
  const before = account.signedIn;
  const now = await claude.account();
  if (now) account = now;
  if (account.signedIn && account.email) {
    const known = appDb.get<string>('claudeEmail');
    if (known && known !== account.email) router.clearLimits('claude'); // Another account has a plan of its own.
    if (known !== account.email) appDb.set('claudeEmail', account.email);
  }
  if (!before && account.signedIn) { router.accessible('claude'); wakeAll(); }
  void planRefreshed();
  changed();
}

/** Hermes needs its connection to Claude only when it, or the backup, uses the owner's Claude plan. */
const hermesOnClaude = () => { const a = appDb.settings(); return a.provider === 'claude' || a.hermesProvider === 'claude' || a.backups.includes('claude'); };

/** Hermes answers through the same Claude sign-in or the same AI, so connecting one connects both. */
function setUpHermes(s: Slot): Promise<void> {
  if (s.db.get('hermesReady') && tools.hermes() && (!hermesOnClaude() || s.db.get('hermesReady') !== 'other')) return Promise.resolve();
  s.hermesSetup ??= (async () => {
    await tools.installHermes();
    const claude = hermesOnClaude();
    if (!test?.hermesReady) await s.hermes.configure(claude);
    s.db.set('hermesReady', claude ? true : 'other');
    changed();
  })().finally(() => { s.hermesSetup = null; });
  return s.hermesSetup;
}

/** Takes a channel off YouTube's sign-in. The other channels may share its Google account, so theirs is left alone. */
const signOutOfYouTube = (s: Slot) => s.youtube.disconnect(!slots.some((o) => o !== s && o.youtube.connected));

async function loadChannel(s: Slot) {
  const c = await s.youtube.channel();
  if (c && slots.some((o) => o !== s && o.db.get<Channel>('channel')?.id === c.id)) {
    await signOutOfYouTube(s);
    s.db.set('channel', null);
    changed();
    throw new Error(`"${c.title}" is already in Hydrogen. Choose another channel on Google's page.`);
  }
  s.db.set('channel', c);
  if (c) s.db.set('youtubeLost', false);
  changed();
}

/** A channel that was removed earlier comes back with its videos and Hermes' memory when it is connected again. */
function bringBack(s: Slot): boolean {
  const c = s.db.get<Channel>('channel');
  const id = c && !s.db.settings().onboarded ? registry.earlier(c.id) : null;
  if (!id) return false;
  const old = openSlot(id);
  seal(old.db, 'googleTokens', unseal<Tokens>(s.db, 'googleTokens'));
  old.db.set('channel', c);
  old.db.set('youtubeLost', false);
  old.db.updateSettings({ paused: old.db.get<boolean>('pausedBefore') ?? false });
  s.db.set('googleTokens', null);
  registry.bringBack(id, s.id);
  slots = slots.map((x) => (x === s ? old : x));
  old.engine.wake();
  changed();
  return true;
}

// Messages on the owner's phone

const messenger = new Messenger({
  hermes: tools.hermes, home: join(root, 'messages'), load: () => unseal<SavedChat>(appDb, 'chat'), save: (v) => seal(appDb, 'chat', v), outbox: { get: () => appDb.get<News[]>('outbox') ?? [], set: (n) => appDb.set('outbox', n) }, changed: () => changed(), config: test?.chat,
  heard: (text) => chat.hear(text),
});
const chatChannels = () => slots.filter((s) => s.db.settings().onboarded).map((s) => ({
  id: s.id, single: s.single, name: nameOf(s), db: s.db, engine: s.engine, hermes: watchHermes(s.hermes, live, s.id),
  ready: Boolean(tools.hermes() && s.db.get('hermesReady')), progress: () => s.meter.read(s.engine.status(), s.db.settings().mode), kept: () => s.kept.list(),
}));
const chat = new Chat({
  channels: chatChannels,
  open: () => registry.active(), router, history: { get: () => appDb.get<Said[]>('talk') ?? [], set: (h) => appDb.set('talk', h) },
  settings: () => appDb.settings(), setApp: (patch) => api.settings(patch), send: (text, picture) => messenger.send(text, picture), typing: () => messenger.typing(), checkPlan: () => checkPlan(false), resumed: () => void planRefreshed(),
  app: () => {
    const u = updater.status();
    const p = power.status();
    const a = appDb.settings();
    const disk = statfsSync(root);
    const gb = (n: number) => `${(n / 1024 ** 3).toFixed(0)} GB`;
    const ai = (who: 'claude' | 'hermes') => router.pick(who)?.name ?? 'nobody right now, everyone is at their limit or not connected';
    const limits = router.views().filter((v) => v.limitedUntil).map((v) => (v.down ? `${v.name} is not working right now. Hydrogen tries it again ${clock(v.limitedUntil!)}.` : `${v.name} is at its usage limit until ${clock(v.limitedUntil!)}.`));
    const missing = tools.statuses().filter((t) => t.state !== 'ready').map((t) => `${t.name} (${t.state})`);
    return [
      `Hydrogen ${u.version}. ${u.phase === 'ready' ? `Version ${u.next} is downloaded and installs when nothing is being made.` : u.phase === 'downloading' ? `Version ${u.next} is being downloaded.` : 'No newer version is waiting.'}`,
      `The videos are made with ${ai('claude')}. You think with ${ai('hermes')}.${a.backups.length ? ` The backups, in this order: ${a.backups.map((id) => preset(id)?.name ?? 'the Claude plan').join(', ')}.` : ' There is no backup AI.'}`,
      ...limits, ...(router.missing() ? [`${router.missing()}.`] : []), ...(missing.length ? [`Programs that are not ready: ${missing.join(', ')}.`] : []),
      `The computer has ${cpus().length} processor threads and ${gb(totalmem())} of memory, ${gb(freemem())} free. ${gb(disk.bavail * disk.bsize)} of disk space are free. ${hardware ? `Rendering on ${hardware.renderer}, encoding with ${hardware.encoderName}.` : ''}`,
      ...(a.powerPriority && native ? [`Power priority is on, and is ${{ low: 'low right now, because the window is minimized or closed or another app is fullscreen over it', normal: 'normal right now', full: 'at full power right now, because nobody is at the computer' }[gears.now]}.`] : []),
      ...(a.powerControl ? [p.problem ?? `Power control is on.${p.wakeAt ? ` If the computer slept now, it would wake ${clock(p.wakeAt)}.` : ''}${p.held ? ` It wanted to sleep at ${clock(p.held.at)}, but another program ${p.held.background ? 'asked Windows to stay on, so it waits for 30 minutes without input instead of 5' : 'was keeping the screen on, as for a film'}. Windows does not say which. The setting sleepAnyway does not wait for other programs.` : ''}`] : []),
    ];
  },
});

/** Writes on its own about what the owner chose in the settings. */
const reporter = new Reporter({
  settings: () => appDb.settings(), ready: () => messenger.ready, tell: (text, picture) => messenger.tell(text, picture), send: (text) => messenger.send(text), remember: (text, asks) => chat.news(text, asks),
  daily: () => dailySummary(chatChannels(), Date.now()), last: { get: () => appDb.get('dailySummary'), set: (v) => appDb.set('dailySummary', v) },
});

/** Passes a notice on, if the owner wants that kind of news. */
function tell(s: Slot, n: Notice) {
  const key = newsOf(n);
  if (!reporter.wants(key)) return;
  const where = slots.length > 1 && !s.single ? `${nameOf(s)}: ` : '';
  const video = n.action?.type === 'review' ? s.db.video(n.action.videoId) : null;
  const picture = video && ['thumbnail.png', 'sheet.jpg'].map((f) => join(video.dir, f)).find((f) => existsSync(f));
  const text = key === 'tellPosted' ? `${where}Published "${n.body}"${n.action?.type === 'open-url' ? `\n${n.action.url}` : ''}`
    : video && s.single ? `"${video.title}" is ready. Download it in Hydrogen, or tell me what should change.`
    : video ? `${where}"${video.title}" is ready.\n\n${video.details?.description.slice(0, 500) ?? ''}\n\nReply "approve", say what should change, or ask me about it.` : `${where}${n.title}. ${n.body}`;
  reporter.say(key, text, { asks: Boolean(video), picture });
}

// Power

/** While the owner is asked something, the computer looks for the answer now and then. */
const ASK_EVERY = 45 * 60_000;
const power = new Power({
  system: WIN && (!test || test.power) ? windowsPower(process.execPath) : null,
  on: () => appDb.settings().powerControl,
  anyway: () => appDb.settings().sleepAnyway,
  working: () => slots.some(working) || slots.some((s) => s.comments.busy) || chat.busy || Boolean(signIn) || slots.some((s) => s.connecting) || tools.statuses().some((t) => t.state === 'installing') || !settled() || updater.status().phase === 'downloading',
  next: () => {
    const times = slots.flatMap((s) => s.engine.nextWork() ?? []);
    if (messenger.ready && slots.some((s) => s.db.videos('awaiting_approval').length && !s.db.settings().paused)) times.push(Date.now() + ASK_EVERY);
    return times.length ? Math.min(...times) : null;
  },
  idle: () => powerMonitor.getSystemIdleTime(),
  say: async (what, until) => {
    if (what === 'soon') { new Notification({ title: 'Going to sleep in a minute', body: 'Everything is done for now. Move the mouse to stay awake.' }).show(); return; }
    // Short naps to look for an answer are not news.
    const short = what === 'sleep' && until !== null && until - Date.now() <= ASK_EVERY;
    if (what === 'sleep') await reporter.sleeping(until, short); else reporter.awake();
  },
  changed: () => changed(),
});

// Power priority

let native: Native | null = null;
let pads = { state: '', at: 0 };
/** Seconds since anyone did something. A controller is only looked at once the mouse and the keyboard are still. */
function idleFor(): number {
  const idle = powerMonitor.getSystemIdleTime();
  if (!native || idle < 60) return idle;
  const state = native.controllers();
  if (state !== pads.state) pads = { state, at: Date.now() };
  return Math.min(idle, (Date.now() - pads.at) / 1000);
}
const gears = new Gears({
  file: GEAR_FILE,
  on: () => appDb.settings().powerPriority && native !== null,
  scene: () => {
    const hidden = !win || !win.isVisible() || win.isMinimized();
    return { hidden, covered: !hidden && !win!.isFocused() && native!.covered(win!.getNativeWindowHandle()), idle: idleFor(), locked: powerMonitor.getSystemIdleState(60) === 'locked', watching: native!.watching() };
  },
  limiter: () => native?.limiter ?? null,
  // What waited for the slower rhythm of the low gear is shown at once.
  changed: () => { if (pending) { clearTimeout(pending); pending = null; } changed(); },
});
govern({ pace: () => paceOf(gears.now), takeIn: (pid) => native?.limiter.add(pid) });
/** Without it Hydrogen works as if power priority was off. */
function shift() {
  try { gears.tick(); } catch (e) {
    console.error('Power priority:', e);
    try { native?.limiter.apply('normal'); } catch { /* Nothing more can be done. */ }
    native = null;
    gears.tick();
  }
}

// Updates

const updates = WIN && app.isPackaged && (!test || test.updates) ? autoUpdater : null;
if (updates && test?.updates) updates.setFeedURL({ provider: 'generic', url: test.updates });
const updater = new Updater({
  version: app.getVersion(),
  source: updates,
  automatic: () => appDb.settings().autoUpdate,
  quiet: () => !slots.some(working) && !chat.busy && !signIn && !slots.some((s) => s.connecting) && settled()
    && !tools.statuses().some((t) => t.state === 'installing') && (!win?.isVisible() || win.isMinimized() || powerMonitor.getSystemIdleTime() > 300),
  beforeInstall: () => { appDb.set('startHidden', !win?.isVisible()); quitting = true; for (const s of slots) s.engine.stop(); },
  changed: () => changed(),
});

function tellAboutUpdate() {
  const before = appDb.get<string>('version');
  const now = app.getVersion();
  if (before === now) return;
  appDb.set('version', now);
  if (before || appDb.settings().onboarded) active().db.addNotice('info', `Hydrogen was updated to ${now}`, 'Everything you had is still here.', { type: 'open-url', label: 'See what is new', url: `https://github.com/CrossbowCraft13/hydrogen/releases/tag/v${now}` });
}

// The window

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;

/** What the app and one channel are set to, as one list. */
const settingsOf = (s: Slot): Settings => ({ ...s.db.settings(), ...Object.fromEntries(APP_SETTINGS.map((k) => [k, appDb.settings()[k]])) });

function showcase(db: Db, videos: VideoWithMetrics[]): Snapshot['showcase'] {
  const done = videos.filter((v) => ['published', 'scheduled', 'publishing', 'awaiting_approval'].includes(v.status) && existsSync(join(v.dir, 'final.mp4')));
  // A channel without Shorts shows its videos instead.
  const pool = done.some((v) => v.format === 'short') ? done.filter((v) => v.format === 'short') : done;
  const out = pool.filter((v) => v.status === 'published');
  const viral = out.reduce<VideoWithMetrics | null>((a, v) => ((v.metrics?.views ?? 0) > (a?.metrics?.views ?? 0) ? v : a), null);
  return { newest: out.at(-1) ?? pool.at(-1) ?? null, viral };
}

function nodes(): { id: NodeId; name: string; ready: boolean; role?: Role }[] {
  return [
    { id: 'hydrogen', name: 'Hydrogen', ready: true }, { id: 'hermes', name: 'Hermes', ready: Boolean(tools.hermes()) }, { id: 'claude', name: 'Claude', ready: account.signedIn || router.missing() === null },
    ...(router.pick('hermes') && router.pick('hermes')!.id !== 'claude' ? [{ id: 'ai', name: router.pick('hermes')!.name, ready: true }] : []),
    { id: 'youtube', name: 'YouTube', ready: slots.some((s) => s.youtube.connected) }, { id: 'analytics', name: 'Analytics', ready: slots.some((s) => s.youtube.connected) },
    { id: 'github', name: 'Updates', ready: updater.status().phase !== 'off' }, { id: 'files', name: 'Project files', ready: true }, { id: 'ffmpeg', name: 'FFmpeg', ready: true },
    { id: 'blender', name: 'Blender', ready: Boolean(tools.blender()) }, { id: 'ytdlp', name: 'yt-dlp', ready: Boolean(tools.ytdlp()) },
    ...tools.craft.filter((c) => c.install || tools.craftCli(c.id)).map((c) => ({ id: c.id, name: c.name, ready: Boolean(tools.craftCli(c.id)) })),
    // The specialists come and go with their work.
    ...slots.flatMap((s) => s.db.videos('producing').flatMap((v) => (v.making?.pieces ?? []).filter((p) => p.state === 'working').map((p) => ({ id: crewNode(v.dir, p.id), name: p.name, ready: true, role: p.role })))),
  ];
}

function snapshot(): Snapshot {
  const at = active();
  const { db, youtube, engine } = at;
  const progress = new Map(slots.map((s) => [s, s.meter.read(s.engine.status(), s.db.settings().mode)]));
  const clean = (v: Video): VideoWithMetrics => ({ ...v, uploadUrl: null, metrics: db.latestMetrics(v.id) });
  const all = db.videos().filter((v) => v.status !== 'discarded').map(clean);
  return {
    channelId: at.id,
    extraChannel: at.id !== FIRST,
    single: at.single ? orderOf(db) : null,
    channels: slots.map((s) => {
      const c = s.db.get<Channel>('channel');
      return { id: s.id, single: s.single, title: nameOf(s), avatar: c?.avatar ?? '', onboarded: s.db.settings().onboarded, phase: s.engine.status().phase, attention: s.db.notices(20).some((n) => !n.read && n.kind !== 'info'), percent: working(s) ? progress.get(s)?.percent ?? null : null };
    }),
    nudges: db.nudges(),
    references: db.references(),
    comments: at.comments.status(),
    progress: progress.get(at) ?? null,
    showcase: showcase(db, all),
    live: live.view(nodes().filter((n) => !at.single || !['youtube', 'analytics'].includes(n.id))),
    update: updater.status(),
    settings: settingsOf(at),
    engine: engine.status(),
    claude: { installed: Boolean(tools.claude()), ...account, signInUrl },
    hermes: { installed: Boolean(tools.hermes() && db.get('hermesReady')) },
    providers: router.views(),
    using: { claude: router.pick('claude')?.id ?? null, hermes: router.pick('hermes')?.id ?? null },
    messaging: messenger.status(),
    power: power.status(),
    gear: { now: gears.now, works: native !== null },
    kept: at.kept.list(),
    style: db.get<string>('look'),
    youtube: {
      hasClient: Boolean(googleClient()), connected: youtube.connected, channel: youtube.connected ? db.get<Channel>('channel') : null,
      needsReconnect: Boolean(db.get('youtubeLost')),
    },
    tools: tools.statuses(),
    hardware,
    videos: all.reverse().slice(0, 60),
    days: db.days(56),
    lessons: db.lessons(12),
    notices: db.notices(),
    activity: db.activity(),
    strategy: db.strategy(),
  };
}

let pending: NodeJS.Timeout | null = null;
let blocker: number | null = null;
function changed() {
  pending ??= setTimeout(() => {
    pending = null;
    if (!slots.length) return;
    win?.webContents.send('state', snapshot());
    // Rendering can take hours. Keep the computer awake for it, and only for it.
    const busy = slots.some(working);
    if (busy && blocker === null) blocker = powerSaveBlocker.start('prevent-app-suspension');
    if (!busy && blocker !== null) { powerSaveBlocker.stop(blocker); blocker = null; }
    for (const s of slots) {
      const fresh = s.db.notices(10).filter((n) => n.id > s.lastNotice);
      s.lastNotice = Math.max(s.lastNotice, ...fresh.map((n) => n.id));
      for (const n of [...fresh].reverse()) tell(s, n);
      if (win?.isFocused()) continue;
      for (const n of fresh) if (n.kind !== 'info') {
        const o = new Notification({ title: slots.length > 1 ? `${nameOf(s)}: ${n.title}` : n.title, body: n.body });
        o.on('click', () => { registry.select(s.id); changed(); show(); });
        o.show();
      }
    }
    const lines = slots.length > 1 ? slots.map((s) => `${nameOf(s)}: ${s.engine.status().text}`).join('\n') : `Hydrogen. ${active().engine.status().text}`;
    tray?.setToolTip(lines.slice(0, 120));
  }, gears.now === 'low' ? 2000 : 120); // Nobody sees the window in the low gear.
}

function show() { if (!win) createWindow(); else { win.show(); if (win.isMinimized()) win.restore(); win.focus(); } }

function createWindow() {
  const dark = appDb.settings().theme === 'dark';
  const area = screen.getPrimaryDisplay().workAreaSize;
  win = new BrowserWindow({
    width: Math.max(1120, Math.min(1680, Math.round(area.width * .84))), height: Math.max(780, Math.min(1050, Math.round(area.height * .88))), minWidth: 860, minHeight: 620, show: false, backgroundColor: dark ? '#0f1114' : '#f7f8f9', title: 'Hydrogen',
    icon: join(res, 'icon.png'), titleBarStyle: 'hidden', ...(WIN ? { titleBarOverlay: { color: '#00000000', symbolColor: '#808790', height: 40 } } : {}),
    webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.once('ready-to-show', () => win?.show());
  win.on('focus', () => { if (!account.signedIn && tools.claude() && !signIn) void checkClaude(); });
  win.on('close', (e) => {
    // Closing the window keeps the channel running. Quit is in the tray menu.
    if (quitting || !slots.some((s) => s.db.settings().onboarded) || !tray) return;
    e.preventDefault();
    win?.hide();
    if (!appDb.get('trayTold')) { appDb.set('trayTold', true); new Notification({ title: 'Hydrogen keeps working', body: 'Your channels run in the background. To stop it, right-click the icon near the clock.' }).show(); }
  });
  win.on('closed', () => { win = null; });
  // The low gear begins and ends with the window, not a moment later.
  for (const e of ['minimize', 'restore', 'show', 'hide', 'focus'] as const) win.on(e as 'focus', shift);
  void win.loadFile(join(__dirname, '..', 'renderer', 'index.html'));
}

function openExternal(url: string) {
  if (!/^https?:\/\//.test(url)) return;
  if (test) { if (url.startsWith('http://127.0.0.1')) void fetch(url); return; }
  void shell.openExternal(url);
}

const LINKS: Record<Link, () => string> = {
  'google-apis': () => 'https://console.cloud.google.com/flows/enableapi?apiid=youtube.googleapis.com,youtubeanalytics.googleapis.com',
  'google-audience': () => 'https://console.cloud.google.com/auth/audience',
  'google-client': () => 'https://console.cloud.google.com/auth/clients/create',
  'create-channel': () => 'https://www.youtube.com/create_channel',
  'channel-studio': () => `https://studio.youtube.com/channel/${active().db.get<Channel>('channel')?.id ?? ''}/editing/profile`,
  'claude-usage': () => 'https://claude.ai/settings/usage',
};

const picture = (s: Slot, kind: 'avatar' | 'banner') => join(s.dir, 'identity', kind === 'avatar' ? 'Hydrogen profile picture.png' : 'banner.jpg');

function login() {
  if (app.isPackaged && WIN && !test) app.setLoginItemSettings({ openAtLogin: appDb.settings().launchAtLogin && slots.some((s) => s.db.settings().onboarded), args: ['--hidden'] });
}

let powerTold = 0;
/** Windows goes back to sleep two minutes after waking by itself, so ask it to wait until the work has begun. */
function holdAwake() { const id = powerSaveBlocker.start('prevent-app-suspension'); setTimeout(() => powerSaveBlocker.stop(id), 4 * 60_000); }

/** The single video whose questions are on screen. */
function asking(): Slot {
  const s = active();
  if (!s.single || s.db.settings().onboarded) throw new Error('This video has been started already.');
  return s;
}
function clearLeftovers() {
  for (const dir of registry.leftovers()) {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); registry.cleared(dir); } catch { /* A file is still open. The next start tries again. */ }
  }
}

let cpuBefore = { idle: 0, all: 0 };

const api: Api = {
  state: async () => snapshot(),
  settings: async (patch) => {
    const clean = Object.fromEntries(Object.entries(patch).filter(([k]) => k in DEFAULT_SETTINGS && !['onboarded', 'mode', 'paused'].includes(k)));
    const mine = Object.entries(clean).filter(([k]) => !(APP_SETTINGS as readonly string[]).includes(k));
    if (mine.length) active().db.updateSettings(Object.fromEntries(mine));
    if ('provider' in clean && clean.provider !== 'claude' && !preset(String(clean.provider))) throw new Error('There is no such AI.');
    if ('backups' in clean) {
      const list = clean.backups as unknown;
      if (!Array.isArray(list) || list.some((id) => id !== 'claude' && !preset(String(id)))) throw new Error('There is no such AI.');
      clean.backups = [...new Set(list)];
    }
    if (mine.length < Object.keys(clean).length) appDb.updateSettings(Object.fromEntries(Object.entries(clean).filter(([k]) => (APP_SETTINGS as readonly string[]).includes(k))));
    if ('launchAtLogin' in clean) login();
    if ('hardwareAcceleration' in clean) void studio();
    if (clean.footage && !tools.ytdlp()) freshen();
    if ('powerPriority' in clean) shift();
    if ('powerControl' in clean) { if (clean.powerControl) void power.look(); else void power.off(); }
    if (['provider', 'hermesProvider', 'backups'].some((k) => k in clean)) { for (const s of slots) if (tools.hermes()) setUpHermes(s).catch(() => {}); wakeAll(); }
    changed();
  },

  claudeSignIn: async () => {
    if (!tools.claude()) await tools.installClaude();
    await checkClaude();
    if (!account.signedIn) {
      signIn?.cancel();
      // Claude Code opens the browser itself. The address is a fallback for when it cannot.
      signIn = claude.signIn((url) => { signInUrl = url; changed(); });
      try { await signIn.done; } finally { signIn = null; signInUrl = null; }
      await checkClaude();
      if (!account.signedIn) throw new Error('The sign-in was not finished.');
    }
    for (const s of slots) await setUpHermes(s);
    for (const { db } of slots) db.markNoticesRead(db.notices().filter((n) => n.action?.type === 'connect-claude').map((n) => n.id));
    wakeAll();
    changed();
  },
  claudeCode: async (code) => { signIn?.submitCode(code); },
  claudeCancel: async () => { signIn?.cancel(); },

  googleClient: async (json) => {
    const c = parseClient(json);
    if (!c) throw new Error('That is not the right file. It should be the JSON file of a "Desktop app" client.');
    seal(appDb, 'googleClient', c);
    changed();
  },
  youtubeConnect: async () => {
    const s = active();
    s.connecting?.abort();
    const mine = s.connecting = new AbortController();
    try { await s.youtube.connect(openExternal, mine.signal); } finally { if (s.connecting === mine) s.connecting = null; }
    show();
    await loadChannel(s);
    if (bringBack(s)) return;
    s.db.markNoticesRead(s.db.notices().filter((n) => n.action?.type === 'connect-youtube').map((n) => n.id));
    s.engine.wake();
  },
  youtubeCancel: async () => { active().connecting?.abort(); },
  youtubeDisconnect: async () => { const s = active(); s.engine.stop(); await signOutOfYouTube(s); s.db.set('channel', null); changed(); },
  youtubeCheck: () => loadChannel(active()),

  identityDraft: async (about) => {
    if (!about.trim()) throw new Error('Say in a few words what the channel is about.');
    return claude.ask(identityPrompt(about.trim(), active().db.get<Channel>('channel')?.title ?? ''), IdentitySchema, router.pick('claude', 'words') ?? undefined);
  },
  identityPicture: async (kind, data) => {
    const m = /^data:image\/(?:png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(data);
    if (!m || (kind !== 'avatar' && kind !== 'banner')) throw new Error('That picture could not be used.');
    const s = active();
    mkdirSync(join(s.dir, 'identity'), { recursive: true });
    writeFileSync(picture(s, kind), Buffer.from(m[1], 'base64'));
  },
  identityApply: async (d) => {
    const s = active();
    const { db, youtube } = s;
    const c = db.get<Channel>('channel');
    if (!c) throw new Error('Connect your YouTube channel first.');
    db.set('keywords', d.keywords);
    if (d.description !== c.description || d.keywords.length) await youtube.updateChannel(c.id, { description: d.description, keywords: d.keywords, language: db.settings().language });
    if (d.banner) await youtube.setBanner(picture(s, 'banner'));
    await loadChannel(s);
    return { finishOnYouTube: d.avatar || d.name.trim() !== c.title };
  },
  finishOnYouTube: async (name) => {
    clipboard.writeText(name);
    openExternal(LINKS['channel-studio']());
    const file = picture(active(), 'avatar');
    if (existsSync(file) && !test) shell.showItemInFolder(file);
  },

  installStudio: async () => { const r = await tools.installStudio(active().single ? notNeeded(orderOf(active().db)) : active().db.settings().footage ? [] : ['ytdlp']); void studio(); return r; },
  finish: async () => {
    const s = active();
    if (!s.db.settings().about.trim()) throw new Error('Tell Hydrogen what the channel is about first.');
    await setUpHermes(s);
    s.db.updateSettings({ onboarded: true });
    login();
    s.engine.wake();
    changed();
  },

  mode: async (m) => { if (m === 'auto' || m === 'manual') active().engine.setMode(m); changed(); },
  pause: async (p) => { active().engine.pause(Boolean(p)); if (!p) void planRefreshed(); },
  approve: async (id, title, description) => owner(id).engine.approve(id, { title, description }),
  change: async (id, feedback) => owner(id).engine.requestChanges(id, feedback),
  discard: async (id) => owner(id).engine.discard(id),
  noticesRead: async () => { active().db.markNoticesRead(); changed(); },
  refresh: async () => {
    const s = active();
    try { await loadChannel(s); await s.engine.refresh(); } catch (e) {
      if (e instanceof ReconnectError) { s.db.set('youtubeLost', true); changed(); }
      throw e;
    }
  },

  channelAdd: async () => {
    const unfinished = slots.find((s) => !s.single && !s.db.settings().onboarded);
    if (unfinished) { registry.select(unfinished.id); changed(); return; }
    const { language, model } = active().db.settings();
    const s = openSlot(registry.add());
    s.db.updateSettings({ language, model });
    slots = [...slots, s].sort((a, b) => Number(a.single) - Number(b.single));
    changed();
    // Hermes gets a separate memory for this channel. If it fails now, the last step of setup tries again and says why.
    setUpHermes(s).catch(() => {});
  },
  channelSelect: async (id) => { registry.select(id); changed(); },
  channelRemove: async (id) => {
    const s = slots.find((x) => x.id === id && !x.single);
    if (!s) return;
    const c = s.db.get<Channel>('channel');
    registry.remove(id, s.db.settings().onboarded ? c?.id ?? null : null);
    s.connecting?.abort();
    s.db.set('pausedBefore', s.db.settings().paused);
    s.engine.pause(true);
    await signOutOfYouTube(s);
    slots = slots.filter((x) => x !== s);
    login();
    changed();
  },

  singleAdd: async () => {
    const unfinished = slots.find((s) => s.single && !s.db.settings().onboarded);
    if (unfinished) { registry.select(unfinished.id); changed(); return; }
    const { language, model } = active().db.settings();
    const s = openSlot(registry.add('singles'));
    s.db.updateSettings({ language, model });
    slots = [...slots, s];
    changed();
    setUpHermes(s).catch(() => {}); // Tried again at the start, which says why it failed.
  },
  singleOrder: async (patch) => { const s = asking(); s.db.set('order', answered(orderOf(s.db), Object(patch), tools.statuses().map((t) => t.id))); changed(); },
  singleMedia: async () => {
    const s = asking();
    const o: Electron.OpenDialogOptions = { title: 'Choose pictures, clips or sound', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Pictures, clips and sound', extensions: MEDIA_TYPES }] };
    const { filePaths } = await (win ? dialog.showOpenDialog(win, o) : dialog.showOpenDialog(o));
    if (!filePaths.length) return;
    const { added, refused } = await takeMedia(media(), join(s.dir, 'media'), join(s.dir, 'previews'), filePaths, orderOf(s.db).media);
    const now = orderOf(s.db); // Other answers may have come in while the files were copied.
    s.db.set('order', { ...now, media: [...now.media, ...added] });
    changed();
    if (refused.length) throw new Error(`These could not be used: ${refused.slice(0, 5).join(', ')}${refused.length > 5 ? ` and ${refused.length - 5} more` : ''}. Hydrogen takes up to 30 common picture, video and sound files.`);
  },
  singleMediaRemove: async (file) => {
    const s = asking();
    const o = orderOf(s.db);
    if (!o.media.some((m) => m.file === file)) return;
    for (const f of [join(s.dir, 'media', file), join(s.dir, 'previews', `${file}.jpg`)]) rmSync(f, { force: true });
    s.db.set('order', { ...o, media: o.media.filter((m) => m.file !== file) });
    changed();
  },
  singleStart: async () => {
    const s = asking();
    const o = orderOf(s.db);
    const why = unready(o) ?? missingFor(o);
    if (why) throw new Error(why);
    await setUpHermes(s);
    s.db.updateSettings({ onboarded: true });
    login();
    s.engine.wake();
    changed();
  },
  singleRetry: async (id) => owner(id).engine.retry(id),
  singleRemove: async (id) => {
    const s = slots.find((x) => x.id === id && x.single);
    if (!s) return;
    registry.removeSingle(id);
    s.engine.pause(true);
    slots = slots.filter((x) => x !== s);
    login();
    changed();
    // The programs at work need a moment to let go of the files. What is still held then is deleted at the next start.
    void Promise.allSettled([s.engine.settled(), s.hermesSetup]).then(() => { s.db.close(); clearLeftovers(); }).catch(() => {});
  },
  download: async (id) => {
    const s = owner(id);
    const v = s.db.video(id);
    if (!v || !['awaiting_approval', 'finished'].includes(v.status)) throw new Error('This video is not finished yet.');
    const o: Electron.SaveDialogOptions = { title: 'Save the video', defaultPath: join(app.getPath('downloads'), fileName(v.title)), filters: [{ name: 'Video', extensions: ['mp4'] }] };
    const { filePath } = await (win ? dialog.showSaveDialog(win, o) : dialog.showSaveDialog(o));
    if (!filePath) return null;
    await saveCopy(join(v.dir, 'final.mp4'), filePath);
    // Saving it is the owner's yes. Nobody has to be asked about it any more.
    if (s.single && s.db.video(id)?.status === 'awaiting_approval') s.engine.approve(id);
    s.db.markNoticesRead(s.db.notices().filter((n) => n.action?.type === 'review' && n.action.videoId === id).map((n) => n.id));
    changed();
    return filePath;
  },

  library: async (fresh) => {
    const s = active();
    if (fresh && s.youtube.connected) await refreshLibrary(s.db, s.youtube);
    return readLibrary(s.db);
  },
  libraryDelete: async (youtubeId) => {
    const s = active();
    if (!readLibrary(s.db).some((i) => i.youtubeId === youtubeId)) throw new Error('This video is not in the list any more.');
    await s.youtube.deleteVideo(youtubeId);
    forgetPost(s.db, youtubeId);
    changed();
  },
  nudge: async (text, videos) => {
    active().engine.nudge(String(text), videos);
  },
  nudgeRemove: async (id) => { active().db.removeNudge(id); changed(); },
  referenceAdd: async (text) => {
    const s = active();
    try { return await addReferences(s.db, s.youtube, String(text).slice(0, 2000)); } finally { changed(); void s.engine.kick(); }
  },
  referenceRemove: async (id) => { active().db.removeReference(id); changed(); },

  commentsCheck: () => active().comments.check(),
  commentShow: (id) => active().comments.show(String(id)),
  commentRemove: (id) => active().comments.remove(String(id)),

  system: async () => {
    const now = cpus().reduce((a, c) => { const t = c.times; return { idle: a.idle + t.idle, all: a.all + t.user + t.nice + t.sys + t.irq + t.idle }; }, { idle: 0, all: 0 });
    const all = now.all - cpuBefore.all;
    const cpu = all > 0 ? 1 - (now.idle - cpuBefore.idle) / all : 0;
    cpuBefore = now;
    const disk = statfsSync(root);
    return { cpu, memoryUsed: totalmem() - freemem(), memoryTotal: totalmem(), diskFree: disk.bavail * disk.bsize, diskTotal: disk.blocks * disk.bsize, programs: running(), cores: cpus().length };
  },
  updateCheck: async () => { if (updates) await live.track('hydrogen', 'github', 'Looking for a new version', null, () => updater.check()); },
  updateInstall: async () => updater.install(),

  providerConnect: async (id, key, url) => { await router.connect(id, String(key), String(url)); void share(id); wakeAll(); },
  providerForget: async (id) => {
    router.forget(id);
    const a = appDb.settings();
    appDb.updateSettings({
      models: Object.fromEntries(Object.entries(a.models).filter(([k]) => k !== id)), taskModels: Object.fromEntries(Object.entries(a.taskModels).filter(([k]) => k !== id)),
      ...(a.provider === id ? { provider: 'claude' } : {}), ...(a.hermesProvider === id ? { hermesProvider: 'same' } : {}), backups: a.backups.filter((b) => b !== id),
    });
    changed();
    if (id === 'deepai') await gateway.remove();
  },
  providerCheck: async (id, model) => {
    if (model !== null && (typeof model !== 'string' || model.length > 200)) throw new Error('Choose a model.');
    await router.check(id, model);
    const { [id]: _old, ...rest } = appDb.settings().models;
    appDb.updateSettings({ models: model ? { ...rest, [id]: model } : rest });
    if (!model) void share(id);
    wakeAll();
    changed();
  },
  providerTask: async (id, task, model) => {
    if (!TASKS.some((t) => t.task === task) || (model !== null && (typeof model !== 'string' || model.length > 200))) throw new Error('Choose a model.');
    if (id === 'claude' ? model && !['opus', 'sonnet'].includes(model) : !preset(id)) throw new Error('Choose a model.');
    if (model && id !== 'claude') {
      const { sees } = await router.check(id, model);
      if (task === 'look' && !sees) throw new Error('This model cannot see pictures.');
    }
    const all = appDb.settings().taskModels;
    const { [task]: _old, ...rest } = all[id] ?? {};
    appDb.updateSettings({ taskModels: { ...all, [id]: model ? { ...rest, [task]: model } : rest } });
    changed();
  },
  providerKeyPage: async (id) => { const page = id === 'deepai' ? await gateway.start() : preset(id)?.keyPage; if (page) openExternal(page); },
  agentsSetUp: async () => {
    if (!tools.claude()) await tools.installClaude();
    for (const s of slots) await setUpHermes(s);
    for (const { db } of slots) db.markNoticesRead(db.notices().filter((n) => n.action?.type === 'connect-ai').map((n) => n.id));
    wakeAll();
    changed();
  },

  messagingConnect: (platform, token, extra) => messenger.connect(platform, String(token), String(extra)),
  messagingHelp: async (platform) => { if (platform in CHAT_HELP) openExternal(CHAT_HELP[platform]); },
  messagingTest: async () => { await messenger.send(`This is a test from Hydrogen. ${CHAT_NAMES[messenger.status().platform ?? 'telegram']} works.`); },
  messagingDisconnect: async () => { const gone = messenger.disconnect(); chat.forget(); await gone; }, // The folder can take a minute, and a new conversation may have begun by then.

  powerAllowWake: () => power.allowWake(),
  stayAwake: async () => power.stayAwake(),
  keptRemove: async (id) => { active().kept.remove(String(id)); changed(); },
  styleSet: async (text) => { active().db.set('look', String(text).trim().slice(0, 1500) || null); changed(); },

  link: async (l) => { if (l in LINKS) openExternal(LINKS[l]()); },
  openUrl: async (url) => openExternal(url),
  showFiles: async (id) => { const v = owner(id).db.video(id); if (v && existsSync(v.dir)) void shell.openPath(v.dir); },
};

ipcMain.handle('api', async (e, name: keyof Api, args: unknown[]) => {
  if (e.senderFrame !== win?.webContents.mainFrame || !Object.hasOwn(api, name)) return { error: 'Not allowed' };
  try { return { value: await (api[name] as (...a: unknown[]) => Promise<unknown>)(...args) }; } catch (err) { return { error: (err as Error).message }; }
});

/** Serves a video's own files to the player, with seeking. */
function serveMedia(req: Request): Response {
  const u = new URL(req.url);
  // The small pictures of an owner's files, by the id of the single video's tab.
  const tab = slots.find((s) => s.single && s.id === u.hostname);
  if (tab) {
    const m = orderOf(tab.db).media.find((x) => x.file === u.pathname.slice(1));
    const small = m && join(tab.dir, 'previews', `${m.file}.jpg`);
    return small && existsSync(small) ? new Response(readFileSync(small), { headers: { 'content-type': 'image/jpeg' } }) : new Response(null, { status: 404 });
  }
  const v = owner(u.hostname).db.video(u.hostname);
  const name = u.pathname.slice(1);
  const file = v && ['final.mp4', 'thumbnail.png', 'sheet.jpg'].includes(name) ? join(v.dir, name) : null;
  if (!file || !existsSync(file)) return new Response(null, { status: 404 });
  const size = statSync(file).size;
  const type = name.endsWith('.mp4') ? 'video/mp4' : name.endsWith('.png') ? 'image/png' : 'image/jpeg';
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.get('range') ?? '');
  const from = m ? (m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]))) : 0;
  const to = m?.[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (from >= size) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
  return new Response(Readable.toWeb(createReadStream(file, { start: from, end: to })) as ReadableStream, {
    status: m ? 206 : 200,
    headers: { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': String(to - from + 1), ...(m ? { 'content-range': `bytes ${from}-${to}/${size}` } : {}) },
  });
}

// The alarm that wakes the computer starts Hydrogen again, quietly.
app.on('second-instance', (_e, argv) => { if (argv.includes('--hidden')) for (const s of slots) void s.engine.kick(); else show(); });
app.on('activate', show);
app.on('window-all-closed', () => { if (!tray || !slots.some((s) => s.db.settings().onboarded)) app.quit(); });
app.on('before-quit', () => { quitting = true; for (const s of slots) s.engine.stop(); signIn?.cancel(); messenger.stop(); router.relay.stop(); killAll(); });

void app.whenReady().then(async () => {
  app.setAppUserModelId('com.crossbowcraft13.hydrogen');
  clearLeftovers();
  slots = registry.ids().map(openSlot);
  if (WIN) native = await windowsNative().catch((e) => { console.error('Power priority:', e); return null; }); // Before the first program starts.
  tellAboutUpdate();
  protocol.handle('media', serveMedia);
  try {
    tray = new Tray(nativeImage.createFromPath(join(res, 'icon.png')).resize({ width: 32, height: 32 }));
    tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Open Hydrogen', click: show }, { label: 'Pause or resume all channels', click: () => { const stop = slots.some((s) => !s.db.settings().paused); for (const s of slots) s.engine.pause(stop); } }, { type: 'separator' }, { label: 'Quit', click: () => app.quit() }]));
    tray.on('click', show);
  } catch { tray = null; }
  const hidden = process.argv.includes('--hidden') || appDb.get<boolean>('startHidden');
  appDb.set('startHidden', false);
  if (!hidden || !active().db.settings().onboarded) createWindow();
  await router.relay.start();
  await checkClaude();
  messenger.listen();
  // Windows starts Hydrogen quietly at sign-in, and so does the alarm that wakes the computer.
  if (process.argv.includes('--hidden') || uptime() < 10 * 60) reporter.turnedOn();
  for (const s of slots) {
    if (s.youtube.connected) void loadChannel(s).catch((e) => { if (e instanceof ReconnectError) { s.db.set('youtubeLost', true); changed(); } });
    if (router.missing() === null && s.id !== FIRST) setUpHermes(s).catch(() => {});
  }
  if (tools.blender()) void studio();
  for (const s of slots) void s.engine.kick();
  setInterval(() => { for (const s of slots) { void s.engine.kick(); void s.engine.backToClaude(); s.comments.tick(); } reporter.tick(); }, 60_000);
  // A plan can have room before the time that was given. While a backup works in its place, that is worth asking more often.
  // Not twice within an hour: if Claude refuses all the same, the work would only go back and forth.
  let early = 0;
  setInterval(() => {
    if (Date.now() - early < 3_600_000 || !router.limitedUntil('claude') || !slots.some((s) => s.engine.away)) return;
    void planRefreshed().then(() => { if (!router.limitedUntil('claude')) { early = Date.now(); for (const s of slots) void s.engine.backToClaude(); } });
  }, 5 * 60_000);
  if (!test) for (const id of router.unshared()) void share(id);
  // Frames are counted in another process, so progress is read again while something is being made.
  setInterval(() => { if (gears.now !== 'low' && win?.isVisible() && slots.some(working)) changed(); }, 1500);
  setInterval(shift, 2000);
  // Power: the computer may only sleep when all is done, and picks up at once when it wakes.
  if (appDb.settings().powerControl) void power.look();
  setInterval(() => { for (const s of slots) if (working(s)) s.meter.read(s.engine.status(), s.db.settings().mode); void power.tick().catch((e) => { if (Date.now() - powerTold > 6 * 3_600_000) { powerTold = Date.now(); active().db.addNotice('info', 'The computer could not be put to sleep', (e as Error).message); changed(); } }); }, 10_000);
  powerMonitor.on('resume', () => { void power.woke().then(() => reporter.awake()); for (const s of slots) void s.engine.kick(); holdAwake(); });
  freshen();
  setInterval(freshen, 24 * 3_600_000);
  setInterval(() => updater.tick(), test?.updates ? 1000 : 60_000);
  if (appDb.settings().autoUpdate) setTimeout(() => void api.updateCheck(), test ? 0 : 15_000);
  setInterval(() => { if (!signIn) void checkClaude(); }, 30 * 60_000);
});
