import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { Hermes } from '../../src/main/agents/hermes';
import type { Said } from '../../src/main/agents/talk';
import { Chat } from '../../src/main/chat';
import { Db } from '../../src/main/db';
import { Messenger, type News, type Saved } from '../../src/main/messenger';
import { CLAUDE_ROUTE } from '../../src/main/providers/router';
import { startLlm, textOf } from '../mocks/llm.mjs';
import { startTelegram } from '../mocks/telegram.mjs';
import { real } from './find';

const dir = mkdtempSync(join(tmpdir(), 'hydrogen-talk-'));
const TOKEN = `123:good-talk-${process.pid}`;
const db = new Db(join(dir, 'h.db'));
let phone: Awaited<ReturnType<typeof startTelegram>>;
let llm: Awaited<ReturnType<typeof startLlm>>;
let messenger: Messenger;
let saved: Saved | null = null;
let box: News[] = [];
let history: Said[] = [];
const pause = vi.fn();
const answers = (what: RegExp) => vi.waitFor(() => { const hit = phone.sent.find((x: any) => what.test(x.text)); if (!hit) throw new Error(`Not sent: ${what}. ${JSON.stringify(phone.sent)}`); return hit; }, { timeout: 120_000, interval: 200 });

beforeAll(async () => {
  if (!real.hermes) return;
  phone = await startTelegram();
  llm = await startLlm((r: any) => {
    if (!r.tools?.length) return { text: 'A title' };
    const last = textOf({ messages: [r.messages.findLast((m: any) => m.role === 'user')] });
    if (last.includes('A question from the engine')) return { text: '{"idea":"Crabs"}' };
    return { text: JSON.stringify(/\nmake it post daily\n/.test(last) ? { reply: 'Daily suits the channel.', actions: [{ do: 'set', setting: 'postsPerWeek', value: 7 }] } : { reply: 'Two crabs are being animated.' }) };
  });
  db.updateSettings({ onboarded: true, about: 'The deep sea' });
  db.addActivity('claude', 'Animating two crabs');
  const via = { ...CLAUDE_ROUTE, id: 'custom', quick: 'mock', openai: { url: `${llm.url}/v1`, key: 'x' } };
  const hermes = new Hermes(() => real.hermes, join(dir, 'hermes'), () => real.claude);
  await hermes.configure(false);
  messenger = new Messenger({
    hermes: () => real.hermes, home: join(dir, 'messages'), load: () => saved, save: (s) => { saved = s; }, outbox: { get: () => box, set: (n) => { box = n; } }, changed: () => {}, heard: (t) => chat.hear(t),
    config: { base_url: `${phone.url}/bot`, base_file_url: `${phone.url}/file/bot` },
  });
  const chat = new Chat({
    channels: () => [{
      id: 'main', name: 'Midnight Zone', db, hermes, ready: true, progress: () => null, kept: () => [],
      engine: { status: () => ({ phase: 'producing', text: 'Claude is animating', until: null }), nextWork: () => null, pause, approve: vi.fn(), requestChanges: vi.fn(), discard: vi.fn(), edit: vi.fn(), drop: vi.fn(), nudge: vi.fn(), setMode: vi.fn(), refresh: async () => {}, startNext: () => null },
    }],
    open: () => 'main', router: { pick: () => via, limited: () => {}, unwell: () => {}, nextFree: () => 0, explain: (_r, e) => e }, history: { get: () => history, set: (h) => { history = h; } },
    app: () => [], settings: () => db.settings(), setApp: async () => {}, send: (t, p) => messenger.send(t, p), typing: () => messenger.typing(), checkPlan: async () => {}, resumed: () => {},
  });
  // The channel's own work goes on in the same memory at the same time.
  await Promise.all([messenger.connect('telegram', TOKEN, ''), hermes.ask('A question from the engine', z.object({ idea: z.string() }), { via })]);
  await vi.waitFor(() => expect(messenger.status().phase).toBe('pairing'), { timeout: 300_000, interval: 200 });
  phone.say(`/start ${messenger.status().code}`);
  await answers(/^Connected/);
  await vi.waitFor(() => expect(messenger.status().phase).toBe('on'), { timeout: 60_000, interval: 200 });
}, 700_000);
afterAll(() => { messenger?.stop(); phone?.close(); llm?.close(); });

describe.skipIf(!real.hermes)('a conversation on the phone with the real Hermes', () => {
  it('answers a question with what Hydrogen knows, and shows that it is writing', async () => {
    phone.say('What are you doing right now?');
    await answers(/^Two crabs are being animated\.$/);
    const asked = textOf(llm.seen.findLast((r: any) => r.tools?.length));
    for (const x of ['Claude is animating', 'Animating two crabs', 'What are you doing right now?', 'You run the YouTube channel "Midnight Zone"']) expect(asked).toContain(x);
    expect(phone.typing).toContain('42');
  }, 300_000);

  it('does what it is told, and strangers get nothing', async () => {
    phone.say('make it post daily', 7, 'Stranger');
    phone.say('pause');
    await answers(/^Paused\.$/);
    expect(pause).toHaveBeenCalledWith(true);
    expect(db.settings().postsPerWeek).toBeNull();
    phone.say('make it post daily');
    await answers(/^Daily suits the channel\.\s+Posts per week: 7\. It was automatic\.$/);
    expect(db.settings().postsPerWeek).toBe(7);
    expect(history.map((h) => h.who)).toEqual(['owner', 'hermes', 'owner', 'hydrogen', 'owner', 'hermes']);
    expect(phone.sent.every((x: any) => String(x.chat_id) === '42')).toBe(true);
  }, 300_000);
});
