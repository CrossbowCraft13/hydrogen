// A stand-in for the model APIs. The real Claude Code and Hermes programs run against it,
// so everything except the model's own writing is exercised for real.
import { createServer } from 'node:http';

/** script(request) gets {system, messages, tools, api} and returns {text?, tool?: {name, input}, limit?, broken?}. */
export function startLlm(script, port = 0) {
  const seen = [];
  const server = createServer(async (req, res) => {
    let body = '';
    try { for await (const c of req) body += c; } catch { return; } // Whoever asked was stopped in the middle of it. There is nobody to answer.
    const url = req.url.split('?')[0];
    if (req.method === 'GET' && url.endsWith('/models')) { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock', object: 'model' }] })); return; }
    if (url.endsWith('/count_tokens')) { res.setHeader('content-type', 'application/json'); res.end('{"input_tokens":10}'); return; }
    if (req.method !== 'POST') { res.statusCode = req.method === 'HEAD' ? 200 : 404; res.end(); return; }
    const j = JSON.parse(body || '{}');
    const api = url.endsWith('/chat/completions') ? 'openai' : url.endsWith('/messages') ? 'anthropic' : null;
    if (!api) { res.statusCode = 404; res.end('{}'); return; }
    const request = { ...j, api };
    seen.push(request);
    const a = await script(request);
    if (a.limit) { res.statusCode = 429; res.setHeader('content-type', 'application/json'); res.setHeader('x-should-retry', 'false'); res.end(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'You have hit your usage limit' } })); return; }
    if (a.broken) { res.statusCode = 502; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ error: { message: 'This model is temporarily overloaded' } })); return; }
    const id = `m${seen.length}`;
    const sse = (o, event) => res.write(`${event ? `event: ${event}\n` : ''}data: ${typeof o === 'string' ? o : JSON.stringify(o)}\n\n`);
    if (api === 'anthropic') {
      const blocks = [...(a.text ? [{ type: 'text', text: a.text }] : []), ...(a.tool ? [{ type: 'tool_use', id: `toolu_${id}`, name: a.tool.name, input: a.tool.input }] : [])];
      const stop_reason = a.tool ? 'tool_use' : 'end_turn';
      const base = { id: `msg_${id}`, type: 'message', role: 'assistant', model: j.model, usage: { input_tokens: 10, output_tokens: 10 } };
      if (!j.stream) { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ ...base, content: blocks, stop_reason, stop_sequence: null })); return; }
      res.setHeader('content-type', 'text/event-stream');
      sse({ type: 'message_start', message: { ...base, content: [], stop_reason: null, stop_sequence: null } }, 'message_start');
      blocks.forEach((b, index) => {
        sse({ type: 'content_block_start', index, content_block: b.type === 'text' ? { type: 'text', text: '' } : { ...b, input: {} } }, 'content_block_start');
        sse({ type: 'content_block_delta', index, delta: b.type === 'text' ? { type: 'text_delta', text: b.text } : { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } }, 'content_block_delta');
        sse({ type: 'content_block_stop', index }, 'content_block_stop');
      });
      sse({ type: 'message_delta', delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 10 } }, 'message_delta');
      sse({ type: 'message_stop' }, 'message_stop');
      res.end();
      return;
    }
    const message = { role: 'assistant', content: a.text ?? null, ...(a.tool ? { tool_calls: [{ index: 0, id: `call_${id}`, type: 'function', function: { name: a.tool.name, arguments: JSON.stringify(a.tool.input) } }] } : {}) };
    const finish_reason = a.tool ? 'tool_calls' : 'stop';
    const usage = { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 };
    if (!j.stream) { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ id, object: 'chat.completion', created: 1, model: j.model, choices: [{ index: 0, message, finish_reason }], usage })); return; }
    res.setHeader('content-type', 'text/event-stream');
    sse({ id, object: 'chat.completion.chunk', created: 1, model: j.model, choices: [{ index: 0, delta: message, finish_reason: null }] });
    sse({ id, object: 'chat.completion.chunk', created: 1, model: j.model, choices: [{ index: 0, delta: {}, finish_reason }], usage });
    sse('[DONE]');
    res.end();
  });
  return new Promise((r) => server.listen(port, '127.0.0.1', () => r({ url: `http://127.0.0.1:${server.address().port}`, seen, close: () => server.close() })));
}

/** All the text a request carries, whichever API it came through. */
export function textOf(request) {
  const flat = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => b.text ?? flat(b.content ?? '')).join('\n') : '');
  return [flat(request.system ?? ''), ...request.messages.map((m) => flat(m.content))].join('\n');
}
