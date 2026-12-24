// A stand-in for Telegram's bot service. The real Hermes connects to it.
import { createServer } from 'node:http';

export function startTelegram(port = 0) {
  const sent = [];
  const files = [];
  /** Chats that were shown that an answer is coming. */
  const typing = [];
  const queue = [];
  const waiting = [];
  let next = 1;
  const s = createServer(async (req, res) => {
    const parts = [];
    try { for await (const c of req) parts.push(c); } catch { return; } // Whoever asked was stopped in the middle of it. There is nobody to answer.
    const b = Buffer.concat(parts).toString('latin1');
    const method = req.url.split('?')[0].split('/').pop();
    let p = {}; try { p = JSON.parse(b); } catch { p = Object.fromEntries(new URLSearchParams(b)); }
    const ok = (result) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ ok: true, result })); };
    if (!/^\/bot123:good/.test(req.url)) { res.statusCode = 401; res.end(JSON.stringify({ ok: false, error_code: 401, description: 'Unauthorized' })); return; }
    if (method === 'getMe') return ok({ id: 1, is_bot: true, first_name: 'Hydro', username: 'hydro_bot' });
    if (method === 'getUpdates') {
      const off = Number(p.offset ?? 0);
      const give = () => { if (!res.writableEnded) ok(queue.filter((u) => u.update_id >= off)); };
      if (queue.some((u) => u.update_id >= off)) return give();
      const t = setTimeout(give, Math.min(3, Number(p.timeout ?? 0)) * 1000);
      waiting.push(() => { clearTimeout(t); give(); });
      return;
    }
    if (method === 'sendChatAction') { typing.push(String(p.chat_id ?? new URL(req.url, 'http://x').searchParams.get('chat_id'))); return ok(true); }
    if (/^send(Photo|Document)$/.test(method)) { files.push({ method, body: b }); return ok({ message_id: 900 + files.length, date: 1, chat: { id: 42, type: 'private' } }); }
    if (method === 'sendMessage') { if (p.parse_mode === 'MarkdownV2') p.text = p.text.replace(/\\([^\w\s])/g, '$1'); /* As the owner reads it. */ sent.push(p); return ok({ message_id: 100 + sent.length, date: 1, chat: { id: Number(p.chat_id), type: 'private' }, text: p.text }); }
    ok(true);
  });
  const say = (text, user = 42, name = 'Sam') => { queue.push({ update_id: next, message: { message_id: next++, date: Math.floor(Date.now() / 1000), chat: { id: user, type: 'private', first_name: name }, from: { id: user, is_bot: false, first_name: name }, text } }); waiting.splice(0).forEach((f) => f()); };
  return new Promise((r) => s.listen(port, '127.0.0.1', () => r({ url: `http://127.0.0.1:${s.address().port}`, sent, files, typing, say, close: () => { s.closeAllConnections(); s.close(); } })));
}
