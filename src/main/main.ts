import { app, BrowserWindow, clipboard, ipcMain, Menu, nativeImage, Notification, powerSaveBlocker, protocol, safeStorage, shell, Tray } from 'electron';
import { createReadStream, existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { Api, Link } from '../shared/api';
import { DEFAULT_SETTINGS, type Channel, type Hardware, type Settings, type Snapshot } from '../shared/types';
import { Claude, type ClaudeAccount } from './agents/claude';
import { Hermes } from './agents/hermes';
import { identityPrompt, IdentitySchema } from './agents/prompts';
import { Db } from './db';
import { Engine } from './engine';
import { killAll } from './proc';
import { findHardware } from './studio/hardware';
import { Tools } from './tools';
import { GOOGLE, parseClient, ReconnectError, YouTube, type GoogleClient, type Tokens } from './youtube';

// Automated tests point the app at stand-in services. Nothing here is read in normal use.
const test = process.env.HYDROGEN_TEST ? JSON.parse(process.env.HYDROGEN_TEST) as {
  home: string; google?: typeof GOOGLE; claudeEnv?: Record<string, string>; hermesEnv?: Record<string, string>; hermesReady?: boolean; browser?: boolean;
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

const db = new Db(join(root, 'hydrogen.db'));
if (!db.settings().hardwareAcceleration) app.disableHardwareAcceleration();

// Secrets: encrypted by Windows for this user account.

/** Test runs on Linux have no system keyring. Windows always encrypts with the signed-in user's key. */
if (process.env.HYDROGEN_TEST && process.platform === 'linux') void app.whenReady().then(() => safeStorage.setUsePlainTextEncryption(true));
function seal(key: string, value: unknown) {
  if (value === null) { db.set(key, null); return; }
  if (!safeStorage.isEncryptionAvailable()) throw new Error('This computer cannot store the sign-in safely.');
  db.set(key, safeStorage.encryptString(JSON.stringify(value)).toString('base64'));
}
function unseal<T>(key: string): T | null {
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
const hermes = new Hermes(tools.hermes, join(root, 'hermes'), tools.claude, test?.hermesEnv);
const youtube = new YouTube({
  client: () => unseal<GoogleClient>('googleClient') ?? bundledClient(),
  tokens: () => unseal<Tokens>('googleTokens'),
  save: (t) => seal('googleTokens', t),
}, test?.google);

let account: ClaudeAccount = { signedIn: false, email: null, plan: null };
let hardware: (Hardware & { encoders: string[] }) | null = null;
let hardwareFor = '';
let signIn: ReturnType<Claude['signIn']> | null = null;
let signInUrl: string | null = null;
let connecting: AbortController | null = null;

const media = () => {
  const dir = app.isPackaged ? join(process.resourcesPath, 'ffmpeg') : join(app.getAppPath(), 'vendor', 'ffmpeg');
  const file = (n: string) => { const f = join(dir, n + (WIN ? '.exe' : '')); return existsSync(f) ? f : n; };
  return { ffmpeg: file('ffmpeg'), ffprobe: file('ffprobe') };
};

async function studio() {
  const s = db.settings();
  const key = `${tools.blender()}|${s.hardwareAcceleration}`;
  if (!hardware || hardwareFor !== key) {
    hardware = await findHardware(media().ffmpeg, tools.blender(), s.hardwareAcceleration);
    hardwareFor = key;
    changed();
  }
  return {
    blender: tools.blender(), filmcraft: tools.craftCli('filmcraft'), media: media(), encoders: hardware.encoders,
    // Eevee needs a graphics card even when Cycles finds none it supports, so only the switch decides here.
    gpu: s.hardwareAcceleration, craft: (dir: string) => tools.craftServers(dir),
  };
}

const engine = new Engine({
  db, hermes, claude, youtube, studio, videosDir: join(root, 'videos'), kit: join(res, 'hydrogen_kit.py'),
  region: (app.getLocaleCountryCode() || 'US').toUpperCase(),
  channelName: () => db.get<Channel>('channel')?.title ?? 'the channel',
  blocked: () => !tools.claude() || !account.signedIn ? 'Claude needs you to sign in'
    : !tools.hermes() || !db.get('hermesReady') ? 'Hermes is not set up yet'
      : !youtube.connected || !db.get('channel') || db.get('youtubeLost') ? 'YouTube is not connected'
        : !tools.ready ? 'Blender or FilmCraft is missing' : null,
  changed: () => changed(),
  signedOut: () => {
    account.signedIn = false;
    if (!alreadyAsked('connect-claude')) db.addNotice('action', 'Claude is signed out', 'Sign in again so work can continue.', { type: 'connect-claude', label: 'Sign in' });
  },
  youtubeLost: () => {
    db.set('youtubeLost', true);
    if (!alreadyAsked('connect-youtube')) db.addNotice('action', 'YouTube is disconnected', 'Google ended the connection. Connect again so videos can be published.', { type: 'connect-youtube', label: 'Connect' });
  },
});
const alreadyAsked = (type: string) => db.notices(10).some((n) => !n.read && n.action?.type === type);

async function checkClaude() {
  const before = account.signedIn;
  account = await claude.account();
  if (!before && account.signedIn) engine.wake();
  changed();
}

/** Hermes answers through the same Claude sign-in, so connecting one connects both. */
async function setUpHermes() {
  if (db.get('hermesReady') && tools.hermes()) return;
  await tools.installHermes();
  if (!test?.hermesReady) await hermes.configure();
  db.set('hermesReady', true);
}

async function loadChannel() {
  const c = await youtube.channel();
  db.set('channel', c);
  if (c) db.set('youtubeLost', false);
  changed();
}

// The window

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;

function snapshot(): Snapshot {
  return {
    settings: db.settings(),
    engine: engine.status(),
    claude: { installed: Boolean(tools.claude()), ...account, signInUrl },
    hermes: { installed: Boolean(tools.hermes() && db.get('hermesReady')) },
    youtube: {
      hasClient: Boolean(unseal('googleClient') ?? bundledClient()), connected: youtube.connected, channel: youtube.connected ? db.get<Channel>('channel') : null,
      needsReconnect: Boolean(db.get('youtubeLost')),
    },
    tools: tools.statuses(),
    hardware,
    videos: db.videos().filter((v) => v.status !== 'discarded').reverse().slice(0, 60).map((v) => ({ ...v, uploadUrl: null, metrics: db.latestMetrics(v.id) })),
    days: db.days(56),
    lessons: db.lessons(12),
    notices: db.notices(),
    activity: db.activity(),
    strategy: db.strategy(),
  };
}

let pending: NodeJS.Timeout | null = null;
let lastNotice = db.notices(1)[0]?.id ?? 0;
let blocker: number | null = null;
function changed() {
  pending ??= setTimeout(() => {
    pending = null;
    win?.webContents.send('state', snapshot());
    // Rendering can take hours. Keep the computer awake for it, and only for it.
    const working = ['planning', 'producing', 'describing', 'publishing', 'learning'].includes(engine.status().phase);
    if (working && blocker === null) blocker = powerSaveBlocker.start('prevent-app-suspension');
    if (!working && blocker !== null) { powerSaveBlocker.stop(blocker); blocker = null; }
    const fresh = db.notices(10).filter((n) => n.id > lastNotice);
    lastNotice = Math.max(lastNotice, ...fresh.map((n) => n.id));
    if (!win?.isFocused()) for (const n of fresh) if (n.kind !== 'info') { const o = new Notification({ title: n.title, body: n.body }); o.on('click', show); o.show(); }
    tray?.setToolTip(`Hydrogen. ${engine.status().text}`.slice(0, 120));
  }, 120);
}

function show() { if (!win) createWindow(); else { win.show(); if (win.isMinimized()) win.restore(); win.focus(); } }

function createWindow() {
  const dark = db.settings().theme === 'dark';
  win = new BrowserWindow({
    width: 1120, height: 780, minWidth: 860, minHeight: 620, show: false, backgroundColor: dark ? '#0f1114' : '#f7f8f9', title: 'Hydrogen',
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
    if (quitting || !db.settings().onboarded || !tray) return;
    e.preventDefault();
    win?.hide();
    if (!db.get('trayTold')) { db.set('trayTold', true); new Notification({ title: 'Hydrogen keeps working', body: 'Your channel runs in the background. To stop it, right-click the icon near the clock.' }).show(); }
  });
  win.on('closed', () => { win = null; });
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
  'channel-studio': () => `https://studio.youtube.com/channel/${db.get<Channel>('channel')?.id ?? ''}/editing/profile`,
  'claude-usage': () => 'https://claude.ai/settings/usage',
};

const picture = (kind: 'avatar' | 'banner') => join(root, 'identity', kind === 'avatar' ? 'Hydrogen profile picture.png' : 'banner.jpg');

function login(s: Settings) { if (app.isPackaged && WIN && !test) app.setLoginItemSettings({ openAtLogin: s.launchAtLogin && s.onboarded, args: ['--hidden'] }); }

const api: Api = {
  state: async () => snapshot(),
  settings: async (patch) => {
    const clean = Object.fromEntries(Object.entries(patch).filter(([k]) => k in DEFAULT_SETTINGS && !['onboarded', 'mode', 'paused'].includes(k)));
    const s = db.updateSettings(clean);
    if ('launchAtLogin' in clean) login(s);
    if ('hardwareAcceleration' in clean) void studio();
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
    await setUpHermes();
    db.markNoticesRead(db.notices().filter((n) => n.action?.type === 'connect-claude').map((n) => n.id));
    engine.wake();
    changed();
  },
  claudeCode: async (code) => { signIn?.submitCode(code); },
  claudeCancel: async () => { signIn?.cancel(); },

  googleClient: async (json) => {
    const c = parseClient(json);
    if (!c) throw new Error('That is not the right file. It should be the JSON file of a "Desktop app" client.');
    seal('googleClient', c);
    changed();
  },
  youtubeConnect: async () => {
    connecting?.abort();
    connecting = new AbortController();
    try { await youtube.connect(openExternal, connecting.signal); } finally { connecting = null; }
    show();
    await loadChannel();
    db.markNoticesRead(db.notices().filter((n) => n.action?.type === 'connect-youtube').map((n) => n.id));
    engine.wake();
  },
  youtubeCancel: async () => { connecting?.abort(); },
  youtubeDisconnect: async () => { engine.stop(); await youtube.disconnect(); db.set('channel', null); changed(); },
  youtubeCheck: loadChannel,

  identityDraft: async (about) => {
    if (!about.trim()) throw new Error('Say in a few words what the channel is about.');
    return claude.ask(identityPrompt(about.trim(), db.get<Channel>('channel')?.title ?? ''), IdentitySchema, 'sonnet');
  },
  identityPicture: async (kind, data) => {
    const m = /^data:image\/(?:png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(data);
    if (!m || (kind !== 'avatar' && kind !== 'banner')) throw new Error('That picture could not be used.');
    mkdirSync(join(root, 'identity'), { recursive: true });
    writeFileSync(picture(kind), Buffer.from(m[1], 'base64'));
  },
  identityApply: async (d) => {
    const c = db.get<Channel>('channel');
    if (!c) throw new Error('Connect your YouTube channel first.');
    db.set('keywords', d.keywords);
    if (d.description !== c.description || d.keywords.length) await youtube.updateChannel(c.id, { description: d.description, keywords: d.keywords, language: db.settings().language });
    if (d.banner) await youtube.setBanner(picture('banner'));
    await loadChannel();
    return { finishOnYouTube: d.avatar || d.name.trim() !== c.title };
  },
  finishOnYouTube: async (name) => {
    clipboard.writeText(name);
    openExternal(LINKS['channel-studio']());
    if (existsSync(picture('avatar')) && !test) shell.showItemInFolder(picture('avatar'));
  },

  installStudio: async () => { const r = await tools.installStudio(); void studio(); return r; },
  finish: async () => {
    if (!db.settings().about.trim()) throw new Error('Tell Hydrogen what the channel is about first.');
    login(db.updateSettings({ onboarded: true }));
    engine.wake();
    changed();
  },

  mode: async (m) => { if (m === 'auto' || m === 'manual') engine.setMode(m); changed(); },
  pause: async (p) => engine.pause(Boolean(p)),
  approve: async (id, title, description) => engine.approve(id, { title, description }),
  change: async (id, feedback) => engine.requestChanges(id, feedback),
  discard: async (id) => engine.discard(id),
  noticesRead: async () => { db.markNoticesRead(); changed(); },
  refresh: async () => {
    try { await loadChannel(); await engine.refresh(); } catch (e) {
      if (e instanceof ReconnectError) { db.set('youtubeLost', true); changed(); }
      throw e;
    }
  },
  link: async (l) => { if (l in LINKS) openExternal(LINKS[l]()); },
  openUrl: async (url) => openExternal(url),
  showFiles: async (id) => { const v = db.video(id); if (v && existsSync(v.dir)) void shell.openPath(v.dir); },
};

ipcMain.handle('api', async (e, name: keyof Api, args: unknown[]) => {
  if (e.senderFrame !== win?.webContents.mainFrame || !Object.hasOwn(api, name)) return { error: 'Not allowed' };
  try { return { value: await (api[name] as (...a: unknown[]) => Promise<unknown>)(...args) }; } catch (err) { return { error: (err as Error).message }; }
});

/** Serves a video's own files to the player, with seeking. */
function serveMedia(req: Request): Response {
  const u = new URL(req.url);
  const v = db.video(u.hostname);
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

app.on('second-instance', show);
app.on('activate', show);
app.on('window-all-closed', () => { if (!tray || !db.settings().onboarded) app.quit(); });
app.on('before-quit', () => { quitting = true; engine.stop(); signIn?.cancel(); killAll(); });

void app.whenReady().then(async () => {
  app.setAppUserModelId('com.crossbowcraft13.hydrogen');
  protocol.handle('media', serveMedia);
  try {
    tray = new Tray(nativeImage.createFromPath(join(res, 'icon.png')).resize({ width: 32, height: 32 }));
    tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Open Hydrogen', click: show }, { label: 'Pause or resume', click: () => engine.pause(!db.settings().paused) }, { type: 'separator' }, { label: 'Quit', click: () => app.quit() }]));
    tray.on('click', show);
  } catch { tray = null; }
  if (!process.argv.includes('--hidden') || !db.settings().onboarded) createWindow();
  await checkClaude();
  if (youtube.connected) void loadChannel().catch((e) => { if (e instanceof ReconnectError) { db.set('youtubeLost', true); changed(); } });
  if (tools.blender()) void studio();
  void engine.kick();
  setInterval(() => void engine.kick(), 60_000);
  setInterval(() => { if (!signIn) void checkClaude(); }, 30 * 60_000);
});
