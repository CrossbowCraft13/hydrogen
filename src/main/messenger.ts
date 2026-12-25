import { randomInt } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import type { ChatPlatform, Messaging } from '../shared/types';
import { agentEnv, killTree, run, start } from './proc';

/** The plugin that hands every incoming message to Hydrogen, and to nothing else. Hydrogen decides what Hermes gets to read. */
const PLUGIN = `import json, os, time


def _take(event=None, **_):
    s = event.source
    line = {'platform': getattr(s.platform, 'value', str(s.platform)), 'chat': str(s.chat_id or ''), 'kind': str(s.chat_type or ''),
            'user': str(s.user_id or ''), 'name': str(s.user_name or ''), 'text': str(event.text or '')[:4000], 'at': int(time.time() * 1000)}
    with open(os.path.join(os.environ['HERMES_HOME'], 'inbox.jsonl'), 'a', encoding='utf-8') as f:
        f.write(json.dumps(line) + '\\n')
    return {'action': 'skip', 'reason': 'hydrogen'}


def register(ctx):
    ctx.register_hook('pre_gateway_dispatch', _take)
`;
const MANIFEST = 'name: hydrogen\nversion: 1.0.0\ndescription: Hands messages from the owner to Hydrogen\nprovides_hooks:\n  - pre_gateway_dispatch\n';

export interface Inbound { platform: string; chat: string; kind: string; user: string; name: string; text: string; at: number }
/** The one person Hydrogen talks to, found with a code that only they can see. */
export interface Owner { user: string; chat: string; name: string }
export interface Saved { platform: ChatPlatform; token: string; extra: string; owner: Owner | null }

export interface News { text: string; picture: string | null; at: number; tries: number }
/** Old news is not worth a message any more. */
const STALE = 12 * 3_600_000;

const PREFIX: Record<ChatPlatform, string> = { telegram: 'TELEGRAM', discord: 'DISCORD', slack: 'SLACK' };
const TOKEN: Record<ChatPlatform, RegExp> = { telegram: /^\d+:[\w-]{20,}$/, discord: /^[\w-]{20,}\.[\w-]+\.[\w-]{20,}$/, slack: /^xoxb-[\w-]+$/ };
export const CHAT_NAMES: Record<ChatPlatform, string> = { telegram: 'Telegram', discord: 'Discord', slack: 'Slack' };
export const CHAT_HELP: Record<ChatPlatform, string> = { telegram: 'https://t.me/BotFather', discord: 'https://discord.com/developers/applications', slack: `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(JSON.stringify({
    display_information: { name: 'Hydrogen' }, features: { bot_user: { display_name: 'Hydrogen', always_online: true }, app_home: { messages_tab_enabled: true, messages_tab_read_only_enabled: false } },
    oauth_config: { scopes: { bot: ['chat:write', 'im:history', 'im:read', 'im:write', 'users:read', 'files:write'] } },
    settings: { event_subscriptions: { bot_events: ['message.im'] }, socket_mode_enabled: true, org_deploy_enabled: false, token_rotation_enabled: false },
  }))}` };
/** Where each service says whose token it is. */
const WHO: Record<ChatPlatform, (token: string) => [string, RequestInit]> = {
  telegram: (t) => [`https://api.telegram.org/bot${t}/getMe`, {}],
  discord: (t) => ['https://discord.com/api/v10/users/@me', { headers: { authorization: `Bot ${t}` } }],
  slack: (t) => ['https://slack.com/api/auth.test', { method: 'POST', headers: { authorization: `Bearer ${t}` } }],
};

export interface MessengerDeps {
  hermes: () => string | null;
  home: string;
  load: () => Saved | null;
  save: (s: Saved | null) => void;
  /** News that has not arrived yet. It is kept, so closing the app or a lost connection does not swallow it. */
  outbox: { get: () => News[]; set: (n: News[]) => void };
  /** A message from the owner. Whatever it returns is sent back. */
  heard: (text: string) => Promise<string | null>;
  changed: () => void;
  /** Only for tests: a stand-in for the messaging service. */
  config?: Record<string, unknown>;
}

/**
 * Talks to the owner on their phone through Hermes' own messaging. It has a separate Hermes folder without any model,
 * so a stranger who finds the bot gets no answer, and only the owner's messages are read.
 */
export class Messenger {
  private child: ChildProcess | null = null;
  private state: Messaging = { platform: null, phase: 'off', code: null, to: null, link: null, message: '' };
  private read = 0;
  private wrong = 0;
  private bot: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private restarts = 0;
  /** New starts because Hermes had to download its part first. */
  private fresh = 0;
  private posting = false;
  private sending: Promise<unknown> = Promise.resolve();

  constructor(private readonly d: MessengerDeps) {}

  status(): Messaging { return this.state; }
  /** The owner is known, so messages can be sent. */
  get ready() { return Boolean(this.d.load()?.owner); }

  private set(patch: Partial<Messaging>) { this.state = { ...this.state, ...patch }; this.d.changed(); }

  private env(s: Saved): NodeJS.ProcessEnv {
    const p = PREFIX[s.platform];
    // The token goes to Hermes directly and is never written to a file.
    return agentEnv({
      HERMES_HOME: this.d.home, HERMES_NONINTERACTIVE: '1', PYTHONUTF8: '1', NO_COLOR: '1', [`${p}_BOT_TOKEN`]: s.token, ...(s.platform === 'slack' ? { SLACK_APP_TOKEN: s.extra } : {}),
      // Until the owner is known anyone may write, but the plugin only looks for the code.
      ...(s.owner ? { [`${p}_ALLOWED_USERS`]: s.owner.user, [`${p}_HOME_CHANNEL`]: s.owner.chat } : { [`${p}_ALLOW_ALL_USERS`]: 'true' }),
    });
  }

  private prepare(s: Saved) {
    const plugin = join(this.d.home, 'plugins', 'hydrogen');
    mkdirSync(plugin, { recursive: true });
    writeFileSync(join(plugin, 'plugin.yaml'), MANIFEST);
    writeFileSync(join(plugin, '__init__.py'), PLUGIN);
    // JSON is valid YAML.
    writeFileSync(join(this.d.home, 'config.yaml'), JSON.stringify({ plugins: { enabled: ['hydrogen'] }, platforms: { [s.platform]: { enabled: true, ...(this.d.config ? { extra: this.d.config } : {}) } } }, null, 2));
  }

  async connect(platform: ChatPlatform, token: string, extra: string) {
    const t = token.trim();
    if (!(platform in PREFIX)) throw new Error('Choose where the messages should go.');
    if (!this.d.config && !TOKEN[platform].test(t)) throw new Error(platform === 'telegram' ? 'That does not look like a bot token. BotFather sends it, such as 123456:ABC-DEF.' : 'That does not look like a bot token.');
    if (platform === 'slack' && !/^xapp-/.test(extra.trim())) throw new Error('Slack also needs the app token that starts with xapp-.');
    if (!this.d.hermes()) throw new Error('Hermes has to be set up first.');
    this.bot = await this.who(platform, t);
    this.stop();
    this.d.save({ platform, token: t, extra: extra.trim(), owner: null });
    this.listen();
  }

  /** Asks the service about the token, because Hermes would take half a minute to find out that it is wrong. */
  private async who(platform: ChatPlatform, token: string): Promise<string | null> {
    const [url, init] = this.d.config ? [`${String(this.d.config.base_url)}${token}/getMe`, {}] : WHO[platform](token);
    const r = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) }).catch(() => { throw new Error(`${CHAT_NAMES[platform]} could not be reached.`); });
    const j = await r.json().catch(() => ({})) as { ok?: boolean; id?: string; result?: { username?: string } };
    if ([401, 403, 404].includes(r.status) || (platform !== 'discord' && j.ok === false)) throw new Error(`${CHAT_NAMES[platform]} did not accept the token.`);
    return j.result?.username ?? null;
  }

  /** Starts listening. Safe to call at any time. */
  listen() {
    const s = this.d.load();
    const bin = this.d.hermes();
    if (!s || !bin || this.child) return;
    this.prepare(s);
    const inbox = join(this.d.home, 'inbox.jsonl');
    this.read = existsSync(inbox) ? statSync(inbox).size : 0;
    if (this.read > 1_000_000) { rmSync(inbox, { force: true }); this.read = 0; }
    this.set({ platform: s.platform, phase: 'starting', to: s.owner?.name || null, code: null, link: null, message: '' });
    const child = this.child = start(bin, ['gateway', 'run', '--replace', '--accept-hooks', '-v'], { env: this.env(s), cwd: this.d.home });
    let log = '';
    const look = (chunk: string) => {
      log = (log + chunk).slice(-8000);
      if (this.child !== child || this.state.phase !== 'starting') return;
      if (new RegExp(`${s.platform} connected`, 'i').test(log)) {
        this.restarts = 0;
        this.fresh = 0;
        this.wrong = 0;
        if (s.owner) { this.set({ phase: 'on' }); void this.post(); } else this.ask();
      } else if (/unauthorized|invalid token|InvalidToken|improper token|invalid_auth|token.{0,80} was rejected/i.test(log)) {
        this.stop();
        this.set({ platform: s.platform, phase: 'error', message: `${CHAT_NAMES[s.platform]} did not accept the token.` });
        if (!s.owner) this.d.save(null);
      } else if (this.fresh < 3 && /not installed\. Run: pip install/i.test(log)) {
        // Hermes 1.1 downloads its part for the service, but only finds it after a new start.
        this.fresh++;
        this.stop();
        child.once('close', () => { if (!this.child) this.listen(); });
      }
    };
    child.stdout!.setEncoding('utf8').on('data', look);
    child.stderr!.setEncoding('utf8').on('data', look);
    child.on('error', () => {});
    child.on('close', () => {
      if (this.child !== child) return;
      this.child = null;
      if (this.timer) clearInterval(this.timer);
      this.restarts++;
      this.set({ phase: 'error', code: null, message: `The connection to ${CHAT_NAMES[s.platform]} stopped. Trying again.` });
      setTimeout(() => this.listen(), Math.min(10 * 60_000, 5000 * 2 ** this.restarts)).unref();
    });
    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(() => { void this.collect(inbox); }, 1000);
    this.timer.unref();
  }

  /** Shows a new code. In Telegram a link can carry it, so pressing Start is enough. */
  private ask() {
    const code = String(randomInt(100_000, 1_000_000));
    this.set({ phase: 'pairing', code, link: this.bot ? `https://t.me/${this.bot}?start=${code}` : null });
  }

  private async collect(inbox: string) {
    if (!existsSync(inbox) || statSync(inbox).size <= this.read) return;
    const all = readFileSync(inbox);
    const end = all.lastIndexOf(10) + 1;
    const lines = all.subarray(this.read, end).toString('utf8').split('\n').filter(Boolean);
    this.read = end;
    for (const l of lines) { try { await this.take(JSON.parse(l) as Inbound); } catch { /* Not a message. */ } }
  }

  async take(m: Inbound) {
    const s = this.d.load();
    if (!s || m.platform !== s.platform || m.kind !== 'dm') return;
    if (!s.owner) {
      if (!this.state.code) return;
      if (m.text.trim().replace(/^\/start\s+/, '') !== this.state.code) { // Six digits and a few tries, so guessing leads nowhere.
        if (++this.wrong >= 5) { this.wrong = 0; this.ask(); }
        return;
      }
      this.stop();
      this.d.save({ ...s, owner: { user: m.user, chat: m.chat, name: m.name } });
      this.listen();
      await this.send('Connected. Hydrogen writes to you here, and you can write back as you would to a person. Ask what is going on, or say what should change.').catch(() => {});
      return;
    }
    if (m.user !== s.owner.user || m.chat !== s.owner.chat) return;
    const answer = await this.d.heard(m.text.trim()).catch((e) => (e as Error).message);
    if (answer) await this.send(answer).catch(() => {});
  }

  /** Sends one message, with a picture if there is one. Messages go out one after the other. */
  send(text: string, picture?: string): Promise<void> {
    const mine = this.sending.catch(() => {}).then(() => this.deliver(text, picture));
    this.sending = mine;
    return mine;
  }

  /** Shows the owner that an answer is on its way. Slack has no such sign for bots like this one. */
  typing(): boolean {
    const s = this.d.load();
    if (!s?.owner || s.platform === 'slack') return false;
    const chat = encodeURIComponent(s.owner.chat);
    const [url, headers] = s.platform === 'telegram' ? [`${this.d.config ? String(this.d.config.base_url) : 'https://api.telegram.org/bot'}${s.token}/sendChatAction?chat_id=${chat}&action=typing`, {}]
      : [`https://discord.com/api/v10/channels/${chat}/typing`, { authorization: `Bot ${s.token}` }];
    void fetch(url, { method: 'POST', headers, signal: AbortSignal.timeout(4000) }).then((r) => r.body?.cancel(), () => {});
    return true;
  }

  /** Sends news now, or as soon as it is possible. */
  tell(text: string, picture: string | null = null) {
    if (!this.ready) return;
    this.d.outbox.set([...this.d.outbox.get(), { text, picture, at: Date.now(), tries: 0 }].slice(-30));
    void this.post();
  }

  private async post() {
    if (this.posting) return;
    this.posting = true;
    try {
      for (let n: News | undefined; this.ready && (n = this.d.outbox.get()[0]);) {
        const rest = () => this.d.outbox.set(this.d.outbox.get().slice(1));
        if (Date.now() - n.at > STALE || n.tries >= 6) { rest(); continue; }
        // The words matter more than the picture.
        try { await this.send(n.text, n.picture && n.tries === 0 && existsSync(n.picture) ? n.picture : undefined); rest(); } catch {
          this.d.outbox.set([{ ...n, tries: n.tries + 1 }, ...this.d.outbox.get().slice(1)]);
          if (n.tries) { setTimeout(() => void this.post(), 60_000 * 2 ** n.tries).unref(); return; }
        }
      }
    } finally { this.posting = false; }
  }

  private async deliver(text: string, picture?: string) {
    const s = this.d.load();
    const bin = this.d.hermes();
    if (!s?.owner || !bin) throw new Error('Nobody is connected.');
    // A title could contain this word, and then Hermes would attach a file.
    const clean = text.replace(/MEDIA:/gi, 'Media ');
    const r = await run(bin, ['send', '--to', `${s.platform}:${s.owner.chat}`, '--file', '-', '--quiet'], { env: this.env(s), cwd: this.d.home, input: picture ? `${clean}\n\nMEDIA:${picture}` : clean, timeoutMs: 10 * 60_000 });
    if (r.code !== 0) throw new Error(`The message could not be sent: ${(r.stderr || r.stdout).trim().slice(-200)}`);
  }

  stop() {
    const c = this.child;
    this.child = null;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (c) killTree(c);
  }

  async disconnect() {
    const c = this.child;
    const gone = c && c.exitCode === null && c.signalCode === null ? new Promise((r) => { c.once('close', r); setTimeout(r, 5000).unref(); }) : null;
    this.stop();
    this.d.save(null);
    this.d.outbox.set([]);
    this.state = { platform: null, phase: 'off', code: null, to: null, link: null, message: '' };
    this.d.changed();
    await gone;
    // What Hermes started itself can outlive it for a while, and holds its files or writes new ones. A new connection uses the folder again.
    for (const end = Date.now() + 60_000; ;) {
      await rm(this.d.home, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => {});
      await new Promise((r) => setTimeout(r, 500));
      // What stays behind after that holds no token.
      if (this.d.load() || !existsSync(this.d.home) || Date.now() > end) return;
    }
  }
}

export type Command = { type: 'status' | 'help' | 'pause' | 'resume' } | { type: 'approve' | 'discard'; n: number | null } | { type: 'change'; n: number | null; text: string };

/**
 * Understands the exact commands. Everything else is conversation, and nothing is guessed.
 * A plain yes means approval only when that was asked just before.
 */
export function parseCommand(text: string, asked = false): Command | null {
  const t = text.trim().replace(/^\//, '');
  const simple = /^(status|help|pause|resume)[.!]?$/i.exec(t);
  if (simple) return { type: simple[1].toLowerCase() as 'status' };
  const yes = (asked ? /^(approve|approved|publish|post it|yes|ok|okay)(?: #?(\d+))?[.!]?$/i : /^(approve|approved|publish|post it)(?: #?(\d+))?[.!]?$/i).exec(t);
  if (yes) return { type: 'approve', n: yes[2] ? Number(yes[2]) : null };
  const no = /^discard(?: #?(\d+))?[.!]?$/i.exec(t);
  if (no) return { type: 'discard', n: no[1] ? Number(no[1]) : null };
  const change = /^change(?: #?(\d+))?\s*[:,]\s*([\s\S]{3,1500})$/i.exec(t);
  return change ? { type: 'change', n: change[1] ? Number(change[1]) : null, text: change[2].trim() } : null;
}
