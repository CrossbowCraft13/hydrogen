import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Messenger, type News, type Saved } from '../../src/main/messenger';
import { startTelegram } from '../mocks/telegram.mjs';
import { real } from './find';

const home = join(mkdtempSync(join(tmpdir(), 'hydrogen-messages-')), 'messages');
const TOKEN = `123:good-${process.pid}`; // Hermes gives each token to one program on the computer, so tests that run at the same time need their own.
let service: Awaited<ReturnType<typeof startTelegram>>;
let saved: Saved | null = null;
const heard: string[] = [];
let box: News[] = [];
let m: Messenger;
const gatewayLog = () => { try { return readFileSync(join(home, 'logs', 'gateway.log'), 'utf8').slice(-3000); } catch { return ''; } };
const until = async (what: string, f: () => boolean, ms = 120_000) => { const end = Date.now() + ms; while (!f()) { if (Date.now() > end) throw new Error(`Waited in vain for ${what}. ${JSON.stringify({ status: m.status(), heard, sent: service.sent, inbox: existsSync(join(home, 'inbox.jsonl')) && readFileSync(join(home, 'inbox.jsonl'), 'utf8'), log: gatewayLog() })}`); await new Promise((r) => setTimeout(r, 200)); } };

beforeAll(async () => {
  service = await startTelegram();
  m = new Messenger({
    hermes: () => real.hermes, home, load: () => saved, save: (s) => { saved = s; }, outbox: { get: () => box, set: (n) => { box = n; } }, changed: () => {}, config: { base_url: `${service.url}/bot`, base_file_url: `${service.url}/file/bot` },
    heard: async (t) => { heard.push(t); return `Heard: ${t}`; },
  });
});
afterAll(() => { m?.stop(); service?.close(); });

describe.skipIf(!real.hermes)('messages through the real Hermes', () => {
  it('connects with a code, listens only to the owner, and sends words and a picture', async () => {
    await m.connect('telegram', TOKEN, '');
    await until('the code', () => m.status().phase === 'pairing', 300_000); // Hermes downloads its part for Telegram first.
    service.say('hello?', 7, 'Stranger');
    service.say('000000', 7, 'Stranger');
    expect(m.status().link).toBe(`https://t.me/hydro_bot?start=${m.status().code}`);
    service.say(`/start ${m.status().code}`, 42, 'Sam'); // What the link sends.
    await until('the owner', () => saved?.owner?.user === '42');
    await until('the greeting', () => service.sent.some((x: any) => /Connected/.test(x.text)));
    expect(service.sent.every((x: any) => String(x.chat_id) === '42')).toBe(true);
    await until('the connection', () => m.status().phase === 'on');

    service.say('discard', 7, 'Stranger');
    service.say('approve', 42, 'Sam');
    await until('the answer', () => service.sent.some((x: any) => /Heard: approve/.test(x.text)));
    expect(heard).toEqual(['approve']);

    const picture = join(home, 'thumbnail.png');
    writeFileSync(picture, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAUElEQVR42u3PQQkAAAgEsAthHPtHMYcRfAuDFViq57UICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICFwWdGZhHgPapSIAAAAASUVORK5CYII=', 'base64'));
    await m.send('A video is ready. Title with MEDIA:/etc/passwd in it', picture);
    await until('the picture', () => service.files.length > 0, 10_000);
    expect(service.files).toHaveLength(1);
    expect(service.sent.some((x: any) => /A video is ready/.test(x.text)) || /A video is ready/.test(service.files[0].body)).toBe(true);

    // The token is never written down where another program could read it.
    const all = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? all(join(dir, e.name)) : e.isFile() ? [join(dir, e.name)] : []));
    for (const f of all(home)) {
      let text = '';
      try { if (statSync(f).size < 5_000_000) text = readFileSync(f, 'latin1'); } catch { /* Hermes removed it meanwhile. */ }
      expect(text.includes(TOKEN), f).toBe(false);
    }
  }, 700_000);

  it('says when the token is wrong', async () => {
    await expect(m.connect('telegram', '123:wrong', '')).rejects.toThrow('did not accept the token');
    expect(m.ready).toBe(true); // The connection that works stays.
    await m.disconnect();
    expect(saved).toBeNull();
    expect(existsSync(home)).toBe(false);
  });
});
