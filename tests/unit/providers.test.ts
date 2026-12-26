import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DownError, KeyError, LimitError, SignedOutError } from '../../src/main/agents/errors';
import { renderRoom, teamSize, threadsFor } from '../../src/main/maker';
import { PRESETS, preset, rank } from '../../src/main/providers/presets';
import { resetOf } from '../../src/main/providers/relay';
import { CLAUDE_ROUTE, Router } from '../../src/main/providers/router';
import { fit, fromOpenAi, StreamTranslator, toOpenAi } from '../../src/main/providers/translate';
import { DEFAULT_SETTINGS, type Settings } from '../../src/shared/types';

const HOUR = 3_600_000;

describe('translating between the two forms', () => {
  it('keeps the order of tool answers and moves pictures behind them', () => {
    const out = toOpenAi({
      model: 'm', max_tokens: 50, stream: true, system: [{ type: 'text', text: 'Be brief.' }], output_config: { effort: 'max' }, tool_choice: { type: 'any' },
      tools: [{ name: 'look', description: 'd', input_schema: { $schema: 'x', type: 'object', properties: {} } }, { type: 'web_search', name: 'web' }],
      messages: [
        { role: 'user', content: 'Go' },
        { role: 'assistant', content: [{ type: 'thinking', thinking: 'secret' }, { type: 'text', text: 'Looking' }, { type: 'tool_use', id: 'a', name: 'look', input: { p: 1 } }, { type: 'tool_use', id: 'b', name: 'look', input: {} }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AA' } }] }, { type: 'tool_result', tool_use_id: 'b', is_error: true, content: 'no' }, { type: 'text', text: 'And now?' }] },
      ],
    }, { newLimit: true, effort: true, extra: (id) => (id === 'a' ? { google: { thought_signature: 's' } } : undefined) });
    expect(out.messages.map((m: any) => m.role)).toEqual(['system', 'user', 'assistant', 'tool', 'tool', 'user']);
    expect(out.messages[2].tool_calls[0]).toEqual({ id: 'a', type: 'function', function: { name: 'look', arguments: '{"p":1}' }, extra_content: { google: { thought_signature: 's' } } });
    expect(JSON.stringify(out)).not.toContain('secret');
    expect(out.messages[3]).toMatchObject({ tool_call_id: 'a', content: 'The pictures follow.' });
    expect(out.messages[4].content).toBe('Error: no');
    expect(out.messages[5].content).toEqual([{ type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } }, { type: 'text', text: 'And now?' }]);
    expect(out).toMatchObject({ max_completion_tokens: 50, reasoning_effort: 'high', tool_choice: 'required', stream_options: { include_usage: true } });
    expect(out.tools).toEqual([{ type: 'function', function: { name: 'look', description: 'd', parameters: { type: 'object', properties: {} } } }]);
  });

  it('puts mixed pieces of several calls back together', () => {
    const kept: unknown[] = [];
    const t = new StreamTranslator('m', (id, x) => kept.push([id, x]));
    const d = (delta: object, finish_reason: string | null = null) => ({ choices: [{ delta, finish_reason }] });
    const out = [
      d({ content: 'Hel' }), d({ content: 'lo' }), d({ tool_calls: [{ index: 0, id: 'a', function: { name: 'x', arguments: '{"n"' }, extra_content: { s: 1 } }] }), d({ tool_calls: [{ index: 1, id: 'b', function: { name: 'y', arguments: '{}' } }] }),
      d({ tool_calls: [{ index: 0, function: { arguments: ':1}' } }] }), d({}, 'tool_calls'), { choices: [], usage: { prompt_tokens: 10, completion_tokens: 4, prompt_tokens_details: { cached_tokens: 6 } } },
    ].map((c) => t.chunk(c)).join('') + t.end();
    const events = out.split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6))).filter((e) => e.type !== 'ping');
    expect(events.map((e) => e.type)).toEqual(['message_start', 'content_block_start', 'content_block_delta', 'content_block_delta', 'content_block_stop', 'content_block_start', 'content_block_delta', 'content_block_stop', 'content_block_start', 'content_block_delta', 'content_block_stop', 'message_delta', 'message_stop']);
    expect(events[5].content_block).toMatchObject({ type: 'tool_use', id: 'a', name: 'x' });
    expect(JSON.parse(events[6].delta.partial_json)).toEqual({ n: 1 });
    expect(events[11]).toMatchObject({ delta: { stop_reason: 'tool_use' }, usage: { input_tokens: 4, cache_read_input_tokens: 6, output_tokens: 4 } });
    expect(kept).toEqual([['a', { s: 1 }]]);
    expect(t.end()).toBe('');
  });

  it('makes room by leaving out old tool answers, never instructions or the latest steps', () => {
    const tool = (n: number) => ({ role: 'tool', tool_call_id: `t${n}`, content: `${n}`.repeat(1000) });
    const messages = [{ role: 'system', content: 's'.repeat(1000) }, { role: 'user', content: 'u'.repeat(1000) }, ...Array.from({ length: 9 }, (_, n) => tool(n))];
    const out = fit({ messages }, { most: 9500 })!.messages;
    expect(out.map((m: any) => m.content.startsWith('(Left out'))).toEqual([false, false, true, true, true, false, false, false, false, false, false]);
    expect(out[2].tool_call_id).toBe('t0');
    expect(messages[2].content).toHaveLength(1000);
    expect(fit({ messages }, { most: 5000 })).toBeNull();
    expect(fit({ messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } }, { type: 'text', text: 'What is it?' }] }] }, { blind: true })).toEqual({ messages: [{ role: 'user', content: '(A picture. You cannot see pictures.)\n\nWhat is it?' }] });
  });

  it('always answers with something Claude Code can read', () => {
    expect(new StreamTranslator('m').end()).toContain('"stop_reason":"end_turn"');
    expect(fromOpenAi({ choices: [{ message: { content: null, tool_calls: [{ id: 'a', function: { name: 'x', arguments: 'broken' } }] }, finish_reason: 'stop' }] }, 'm')).toMatchObject({ stop_reason: 'tool_use', content: [{ type: 'tool_use', input: {} }] });
  });
});

describe('choosing a model', () => {
  it('prefers models that see, then the larger memory, then the newest', () => {
    const p = preset('openrouter-free')!;
    const list = rank(p, [{ id: 'a/qwen-9:free', tools: true, sees: false }, { id: 'b/gemma-4:free', tools: true, sees: true, context: 200_000 }, { id: 'c/qwen-vl:free', tools: true, sees: true, context: 32_000 }, { id: 'd/paid', tools: true, sees: true }, { id: 'e/glm:free', tools: false, sees: true }]);
    expect(list.map((m) => m.id)).toEqual(['b/gemma-4:free', 'c/qwen-vl:free', 'a/qwen-9:free']);
    expect(rank(preset('openai')!, ['gpt-5.9', 'gpt-5.10', 'gpt-5.10-mini', 'gpt-image-2', 'text-embedding-3', 'gpt-5-realtime'].map((id) => ({ id }))).map((m) => m.id)[0]).toBe('gpt-5.10');
  });
  it('names every AI once and always with an address or a field for one', () => {
    expect(new Set(PRESETS.map((p) => p.id)).size).toBe(PRESETS.length);
    for (const p of PRESETS) { expect(p.id === 'custom' || /^http/.test(p.openai)).toBe(true); if ((p.kind === 'key' || p.kind === 'free') && p.id !== 'deepai') expect(p.keyPage).toMatch(/^https:/); }
  });
});

describe('the size of the team', () => {
  it('fits the computer and the AI', () => {
    expect(teamSize(null, CLAUDE_ROUTE, null, 16, 32)).toBe(6);
    expect(teamSize(null, CLAUDE_ROUTE, null, 8, 16)).toBe(5);
    expect(teamSize(null, CLAUDE_ROUTE, null, 4, 8)).toBe(3);
    expect(teamSize(null, CLAUDE_ROUTE, null, 2, 8)).toBe(1);
    expect(teamSize(null, { id: 'ollama' }, 'local', 32, 64)).toBe(1);
    expect(teamSize(null, { id: 'openrouter-free' }, 'free', 32, 64)).toBe(2);
    expect(teamSize(50, CLAUDE_ROUTE, null, 2, 4)).toBe(8);
    expect(teamSize(1, CLAUDE_ROUTE, null, 32, 64)).toBe(1); // The team is turned off.
    expect([[16, 32], [8, 16], [4, 8], [2, 8]].map(([c, m]) => renderRoom(c, m))).toEqual([2, 2, 2, 1]);
    expect([[16, 2], [12, 2], [12, 1], [4, 2], [2, 1]].map(([c, r]) => threadsFor(c, r))).toEqual([7, 5, 10, 1, 2]);
  });
});

describe('the door between the agents and another AI', () => {
  let handle: (req: IncomingMessage, body: any, res: ServerResponse) => void;
  let seen: { url: string; headers: IncomingMessage['headers']; body: any }[];
  let server: ReturnType<typeof createServer>;
  let url: string;
  let kv: Map<string, unknown>;
  let secrets: Map<string, string>;
  let settings: Settings;
  let router: Router;
  let now: number;
  const json = (res: ServerResponse, o: unknown, status = 200, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(o)); };
  const answer = (color = 'blue') => ({ id: 'x', choices: [{ message: { tool_calls: [{ id: 'c1', function: { name: 'answer', arguments: JSON.stringify({ color }) } }] }, finish_reason: 'tool_calls' }] });

  beforeEach(async () => {
    seen = [];
    now = Date.now();
    handle = (req, body, res) => (req.url === '/v1/models' ? json(res, { data: [{ id: 'small' }, { id: 'big' }] }) : json(res, answer()));
    server = createServer(async (req, res) => { let b = ''; for await (const c of req) b += c; const body = b ? JSON.parse(b) : null; seen.push({ url: req.url!, headers: req.headers, body }); handle(req, body, res); });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    kv = new Map(); secrets = new Map(); settings = { ...DEFAULT_SETTINGS };
    router = new Router({ settings: () => settings, get: (k) => (kv.get(k) as any) ?? null, set: (k, v) => { kv.set(k, v); }, secret: (k) => secrets.get(k) ?? null, setSecret: (k, v) => { if (v) secrets.set(k, v); else secrets.delete(k); }, claudeReady: () => true, changed: () => {}, now: () => now });
  });
  afterEach(() => { router.relay.stop(); server.close(); server.closeAllConnections(); });
  const post = (path: string, body: object, key = router.relay.token) => fetch(router.relay.address('claude', 'custom') + path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, body: JSON.stringify(body) });

  it('finds out by itself which model works and what it can do', async () => {
    handle = (req, body, res) => {
      if (req.url === '/v1/models') return json(res, { data: [{ id: 'b-broken' }, { id: 'a-blind' }] });
      if (body.model === 'b-broken') return json(res, { error: { message: 'Not on your plan' } }, 403);
      if (JSON.stringify(body).includes('image_url')) return json(res, { error: { message: 'No images' } }, 400);
      return json(res, answer());
    };
    await router.connect('custom', 'secret-key', url);
    expect(router.ready('custom')).toBe(true);
    expect(router.route('custom')).toMatchObject({ model: 'a-blind', sees: false });
    expect(seen[0].headers.authorization).toBe('Bearer secret-key');
    // The key stays inside. Agents only get the door's own password.
    expect(JSON.stringify(router.route('custom'))).not.toContain('secret-key');
    expect(JSON.stringify([...kv])).not.toContain('secret-key');
    expect(JSON.stringify(router.views())).not.toContain('secret-key');
  });

  it('knows a model that sees from one that only guesses', async () => {
    await router.connect('custom', '', url);
    expect(router.route('custom').sees).toBe(true);
    handle = (req, _b, res) => (req.url === '/v1/models' ? json(res, { data: [{ id: 'big' }] }) : json(res, answer('red')));
    await router.connect('custom', '', url);
    expect(router.route('custom').sees).toBe(false);
  });

  it('keeps nothing of a connection that does not work', async () => {
    handle = (_r, _b, res) => json(res, { error: { message: 'bad key' } }, 401);
    await expect(router.connect('custom', 'nope', url)).rejects.toThrow('did not accept this key');
    expect(secrets.size).toBe(0);
    expect(router.ready('custom')).toBe(false);
    await expect(router.connect('custom', '', 'http://example.com')).rejects.toThrow('https');
    await expect(router.connect('custom', '', 'nonsense')).rejects.toThrow('not a web address');
    await expect(router.connect('openai', '', '')).rejects.toThrow('Paste your key');
    handle = (req, _b, res) => (req.url === '/v1/models' ? json(res, { data: [{ id: 'talker' }] }) : json(res, { choices: [{ message: { content: 'Blue!' }, finish_reason: 'stop' }] }));
    await expect(router.connect('custom', '', url)).rejects.toThrow('does not use tools');
  });

  it('refuses anyone without the password of this start', async () => {
    await router.connect('custom', '', url);
    const before = seen.length;
    expect((await post('/v1/messages', { model: 'big', messages: [] }, 'guess')).status).toBe(401);
    expect(seen).toHaveLength(before);
    expect((await fetch(`${router.relay.address('claude', 'nothing')}/v1/messages`, { headers: { 'x-api-key': router.relay.token } })).status).toBe(404);
  });

  it('tries again without the effort setting where a model does not have it', async () => {
    kv.set('ai:gemini', { url, auto: 'gemini-9-pro' });
    secrets.set('aiKey:gemini', 'k');
    await router.relay.start();
    handle = (_r, body, res) => (body.reasoning_effort ? json(res, { error: { message: 'reasoning_effort is not supported' } }, 400) : json(res, { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }));
    const r = await fetch(`${router.relay.address('claude', 'gemini')}/v1/messages`, { method: 'POST', headers: { 'x-api-key': router.relay.token }, body: JSON.stringify({ model: 'gemini-9-pro', output_config: { effort: 'low' }, messages: [{ role: 'user', content: 'hi' }] }) });
    expect(await r.json()).toMatchObject({ content: [{ type: 'text', text: 'ok' }] });
    expect(seen).toHaveLength(2);
  });

  it('remembers when a limit ends and tells it from a refused key', async () => {
    await router.connect('custom', '', url);
    const until = Math.floor(now / 1000) * 1000 + 3 * HOUR;
    handle = (_r, _b, res) => json(res, { error: { message: 'Rate limit exceeded: free-models-per-day' } }, 429, { 'x-ratelimit-reset': String(until) });
    const r = await post('/v1/messages', { model: 'big', messages: [{ role: 'user', content: 'hi' }] });
    expect(r.status).toBe(429);
    expect(await r.json()).toMatchObject({ error: { type: 'rate_limit_error' } });
    const via = router.route('custom');
    const e = router.explain(via, new LimitError(now + HOUR)) as LimitError;
    expect(e).toMatchObject({ until, route: 'custom' });
    expect(router.explain(via, new SignedOutError())).toBeInstanceOf(KeyError);
    expect(router.explain(CLAUDE_ROUTE, new SignedOutError())).toBeInstanceOf(SignedOutError);
    expect(router.explain(via, new Error('Blender crashed')).message).toBe('Blender crashed');
  });

  it('picks who works, and says when someone can again', async () => {
    kv.set('ai:custom', { url, auto: 'big' });
    settings = { ...settings, backups: ['custom'] };
    expect(router.pick('claude')?.id).toBe('claude');
    router.limited('claude', now + 5 * HOUR);
    expect(router.pick('claude')?.id).toBe('custom');
    router.limited('custom', now + 2 * HOUR);
    expect(router.pick('claude')).toBeNull();
    expect(router.nextFree('claude')).toBe(now + 2 * HOUR);
    settings = { ...settings, hermesProvider: 'custom', backups: [] };
    expect(router.pick('hermes')).toBeNull();
    now += 3 * HOUR;
    expect(router.pick('hermes')?.id).toBe('custom');
    expect(router.pick('claude')).toBeNull();
    now += 3 * HOUR;
    expect(router.pick('claude')?.id).toBe('claude');
    expect(router.missing()).toBeNull();
    router.forget('custom');
    expect(router.missing()).toContain('not connected');
  });

  it('tries the backups in the order of the owner', () => {
    kv.set('ai:custom', { url, auto: 'big' });
    kv.set('ai:gemini', { url, auto: 'g' });
    secrets.set('aiKey:gemini', 'k');
    settings = { ...settings, backups: ['openai', 'gemini', 'custom'] }; // The first one is not connected.
    router.limited('claude', now + 5 * HOUR);
    expect(router.pick('claude')?.id).toBe('gemini');
    router.limited('gemini', now + HOUR);
    expect(router.pick('hermes')?.id).toBe('custom');
    router.unwell(new DownError('custom', 'x', 'big', 'error 500'));
    expect(router.pick('claude')).toBeNull();
    expect(router.nextFree('claude')).toBe(now + HOUR / 4);
    expect(router.views().filter((v) => v.limitedUntil).map((v) => [v.id, v.down])).toEqual([['claude', false], ['gemini', false], ['custom', true]]);
    settings = { ...settings, powerControl: true, backupKeepsAwake: false };
    expect(router.nextFree('claude')).toBe(now + 5 * HOUR);
  });

  it('tells an AI that is down from work that went wrong', async () => {
    kv.set('ai:custom', { url, auto: 'big' });
    await router.relay.start();
    const via = router.route('custom');
    const ask = () => post('/v1/messages', { model: 'big', messages: [{ role: 'user', content: 'hi' }] });
    const failed = new Error('API Error');
    handle = (_r, _b, res) => json(res, { error: { message: 'oops' } }, 503);
    await ask();
    expect(router.explain(via, failed)).toMatchObject({ route: 'custom', model: 'big', message: 'Another address is not answering: error 503' });
    handle = (_r, _b, res) => json(res, { error: { message: 'too long' } }, 400);
    kv.set('ai:custom', { url, auto: 'other' });
    expect(router.explain(router.route('custom'), failed)).toBe(failed);
    kv.set('ai:custom', { url, auto: 'big' });
    handle = (_r, _b, res) => json(res, answer());
    await ask();
    expect(router.explain(via, failed)).toBe(failed);
    kv.set('ai:custom', { url: 'http://127.0.0.1:9', auto: 'big' });
    await ask();
    expect(router.explain(via, failed)).toMatchObject({ model: null });
    now += HOUR;
    expect(router.explain(via, failed)).toBe(failed); // Long ago.
  });

  it('gives each task the model that suits it, and does without one that fails', async () => {
    kv.set('ai:deepai', { url, auto: 'glm-9-flash', models: ['glm-9-flash', 'mimo-9-flash', 'deepseek-9-pro', 'deepseek-9-flash'].map((id) => ({ id })) });
    secrets.set('aiKey:deepai', 'k');
    settings = { ...settings, provider: 'deepai' };
    expect(router.route('deepai', 'build').model).toBe('glm-9-flash');
    expect(router.unshared()).toEqual(['deepai']);
    handle = (_r, body, res) => (body.model === 'deepseek-9-pro' ? json(res, { error: { message: 'no' } }, 403) : json(res, answer()));
    await router.share('deepai');
    expect(router.unshared()).toEqual([]);
    const models = () => Object.fromEntries(router.views().find((v) => v.id === 'deepai')!.tasks.map((t) => [t.task, t.model]));
    expect(models()).toEqual({ lead: 'glm-9-flash', build: 'mimo-9-flash', words: 'glm-9-flash', quick: 'deepseek-9-flash' });
    expect(router.pick('claude', 'build')).toMatchObject({ model: 'mimo-9-flash', quick: 'deepseek-9-flash' });
    // The owner's word counts more.
    settings = { ...settings, taskModels: { deepai: { build: 'deepseek-9-flash' } } };
    expect(models().build).toBe('deepseek-9-flash');
    settings = { ...settings, taskModels: {}, models: { deepai: 'deepseek-9-flash' } };
    expect(new Set(Object.values(models()))).toEqual(new Set(['deepseek-9-flash']));
    settings = { ...settings, models: {} };
    // One that fails is replaced by the others, until none is left.
    const via = router.pick('claude', 'build')!;
    router.unwell(new DownError(via.id, via.name, via.model, 'error 500'));
    expect(router.pick('claude', 'build')?.model).toBe('glm-9-flash');
    router.unwell(new DownError(via.id, via.name, 'glm-9-flash', 'error 500'));
    expect(router.pick('claude', 'lead')?.model).toBe('deepseek-9-flash');
    router.unwell(new DownError(via.id, via.name, 'deepseek-9-flash', 'error 500'));
    expect(router.pick('claude', 'lead')).toBeNull();
    now += HOUR;
    expect(router.pick('claude', 'build')?.model).toBe('mimo-9-flash');
  });

  it('lets another model look at pictures when the main one cannot see', async () => {
    kv.set('ai:custom', { url, auto: 'blind', sees: { blind: false }, models: [{ id: 'blind' }, { id: 'guesses' }, { id: 'sees' }] });
    handle = (_r, body, res) => json(res, answer(body.model === 'guesses' ? 'red' : 'blue'));
    await router.share('custom');
    expect(router.route('custom', 'look')).toMatchObject({ model: 'sees', quick: 'sees', sees: true });
    expect(router.route('custom', 'lead')).toMatchObject({ model: 'blind', sees: false });
  });

  it('can spare the Claude plan with Sonnet for the scenes', () => {
    settings = { ...settings, taskModels: { claude: { build: 'sonnet' } } };
    expect(router.pick('claude', 'lead', 'opus')?.model).toBe('opus');
    expect(router.pick('claude', 'build', 'opus')?.model).toBe('sonnet');
  });

  it('gives models on this computer enough room, and refuses ones that are too small', async () => {
    let most = 262_144;
    handle = (req, _b, res) => {
      if (req.url === '/v1/models') return json(res, { data: [{ id: 'qwen3.5:27b' }] });
      if (req.url === '/api/show') return json(res, { model_info: { 'general.architecture': 'qwen', 'qwen.context_length': most } });
      if (req.url === '/api/create') return json(res, { status: 'success' });
      return json(res, { content: [{ type: 'tool_use', id: 'a', name: 'answer', input: { color: 'Blue' } }] });
    };
    await router.connect('ollama', '', url);
    expect(seen.find((s) => s.url === '/api/create')!.body).toEqual({ model: 'hydrogen-qwen3.5-27b', from: 'qwen3.5:27b', parameters: { num_ctx: 131_072 }, stream: false });
    expect(seen.at(-1)).toMatchObject({ url: '/v1/messages', body: { model: 'hydrogen-qwen3.5-27b' } });
    expect(router.route('ollama')).toMatchObject({ model: 'qwen3.5:27b', sees: true });
    most = 32_768;
    kv.clear(); router.relay.stop();
    router = new Router({ settings: () => settings, get: (k) => (kv.get(k) as any) ?? null, set: (k, v) => { kv.set(k, v); }, secret: () => null, setSecret: () => {}, claudeReady: () => true, changed: () => {} });
    await expect(router.connect('ollama', '', url)).rejects.toThrow('can only keep 32,768 tokens');
  });

  it('loads a model in LM Studio with enough room, unless it is there already', async () => {
    let loaded: object[] = [{ id: 'google/gemma-4', config: { context_length: 4096 } }];
    handle = (req, _b, res) => {
      if (req.url === '/v1/models') return json(res, { data: [{ id: 'google/gemma-4' }] });
      if (req.url === '/api/v1/models') return json(res, { models: [{ key: 'google/gemma-4', max_context_length: 262_144, loaded_instances: loaded }] });
      if (req.url === '/api/v1/models/load') return json(res, { instance_id: 'google/gemma-4:2', status: 'loaded' });
      return json(res, answer());
    };
    await router.connect('lmstudio', '', url);
    expect(seen.find((s) => s.url === '/api/v1/models/load')!.body).toEqual({ model: 'google/gemma-4', context_length: 131_072 });
    expect(seen.at(-1)!.body.model).toBe('google/gemma-4:2');
    loaded = [{ id: 'mine', config: { context_length: 200_000 } }];
    now += 11 * 60_000;
    const r = await fetch(`${router.relay.address('openai', 'lmstudio')}/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${router.relay.token}` }, body: JSON.stringify({ model: 'google/gemma-4', messages: [] }) });
    expect(r.status).toBe(200);
    expect(seen.at(-1)!.body.model).toBe('mine');
  });

  it('runs DeepAI through its own program: only free models, no pictures, nothing too long', async () => {
    let starts = 0;
    router.relay.stop();
    router = new Router({ settings: () => settings, get: (k) => (kv.get(k) as any) ?? null, set: (k, v) => { kv.set(k, v); }, secret: (k) => secrets.get(k) ?? null, setSecret: (k, v) => { if (v) secrets.set(k, v); else secrets.delete(k); }, claudeReady: () => true, changed: () => {}, now: () => now, gateway: async () => { starts++; return url; } });
    handle = (req, _b, res) => (req.url === '/v1/models' ? json(res, { data: [{ id: 'claude-opus-9', tier: 'premium', input_modalities: ['text', 'image'] }, { id: 'mimo-9-flash', tier: 'free' }, { id: 'glm-9-flash', tier: 'free', context_window: 200_000 }] }) : json(res, answer()));
    expect(router.views().find((v) => v.id === 'deepai')).toMatchObject({ ready: false, canGetKey: true, warning: expect.stringContaining('block your account') });
    expect(starts).toBe(0);
    await router.connect('deepai', 'sk-mine', '');
    expect(router.views().find((v) => v.id === 'deepai')).toMatchObject({ ready: true, model: 'glm-9-flash', models: ['glm-9-flash', 'mimo-9-flash'], sees: false, limitedUntil: null });
    expect(JSON.stringify(seen)).not.toContain('image_url');
    expect(router.route('deepai').env).toMatchObject({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: '100000', CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: '45' });
    const send = (kind: 'claude' | 'openai', path: string, content: string) => fetch(router.relay.address(kind, 'deepai') + path, { method: 'POST', headers: { authorization: `Bearer ${router.relay.token}` }, body: JSON.stringify({ model: 'glm-9-flash', messages: [{ role: 'user', content }] }) });
    const before = seen.length;
    for (const [kind, path] of [['claude', '/v1/messages'], ['openai', '/chat/completions']] as const) {
      const r = await send(kind, path, 'x'.repeat(200_000));
      expect(r.status).toBe(400);
      expect(await r.text()).toContain('prompt is too long');
      expect((await send(kind, path, 'x'.repeat(100_000))).status).toBe(200);
    }
    expect(seen).toHaveLength(before + 2);
    // Being busy for a moment is not a daily limit.
    handle = (_r, _b, res) => json(res, { error: { message: 'busy' } }, 429);
    await send('claude', '/v1/messages', 'hi');
    expect(router.relay.limitedUntil('deepai')).toBe(now + 5 * 60_000);
  });

  it('reads every way of saying when to come back', () => {
    const h = (o: Record<string, string>) => new Headers(o);
    expect(resetOf(h({ 'x-ratelimit-reset': String(now + HOUR) }), now)).toBe(now + HOUR);
    expect(resetOf(h({ 'x-ratelimit-reset': '90' }), now)).toBe(now + 90_000);
    expect(resetOf(h({ 'retry-after': '30' }), now)).toBe(now + 30_000);
    expect(resetOf(h({}), now)).toBeNull();
  });
});
