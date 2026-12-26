import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Claude } from '../../src/main/agents/claude';
import { LimitError, StalledError } from '../../src/main/agents/errors';
import { CLAUDE_ROUTE, Router } from '../../src/main/providers/router';
import { findEncoders } from '../../src/main/studio/hardware';
import { DEFAULT_SETTINGS } from '../../src/shared/types';
import { startLlm, textOf } from '../mocks/llm.mjs';
import { real } from './find';

const work = mkdtempSync(join(realpathSync.native(tmpdir()), 'hydrogen-claude-'));
const studio = join(work, 'studio.cjs');
type Step = { tool?: { name: string; input: unknown }; text?: string; limit?: boolean; broken?: boolean };
let script: (r: any) => Step | Promise<Step> = () => ({ text: 'ok' });
let llm: Awaited<ReturnType<typeof startLlm>>;
let claude: Claude;

beforeAll(async () => {
  await build({ entryPoints: ['src/main/studio/mcp.ts'], outfile: studio, bundle: true, platform: 'node', format: 'cjs' });
  llm = await startLlm((r: any) => script(r));
  claude = new Claude(() => real.claude, { command: process.execPath, args: [studio], env: {} }, {
    ANTHROPIC_BASE_URL: llm.url, ANTHROPIC_API_KEY: 'test-key', CLAUDE_CONFIG_DIR: join(work, 'config'), DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_MAX_RETRIES: '0',
  });
});
afterAll(() => llm?.close());

/** Plays a list of tool calls, one per turn, and records what came back. */
function play(steps: Step[]) {
  const results: string[] = [];
  const known = new Set<string>();
  let i = 0;
  script = (r) => {
    if (!r.tools?.length) return { text: 'ok' };
    for (const m of r.messages) for (const b of Array.isArray(m.content) ? m.content : []) {
      if (b.type === 'tool_result' && !known.has(b.tool_use_id)) { known.add(b.tool_use_id); results.push(JSON.stringify(b.content).slice(0, 3000)); }
    }
    return steps[i++] ?? { text: 'The video is finished.' };
  };
  return results;
}

const sceneSeconds = 6;
const scene = `import hydrogen_kit as hk
hk.setup(seconds=${sceneSeconds}, scale=1, samples=1, engine='cycles', fps=24)
import bpy
s = bpy.context.scene
s.cycles.max_bounces = 0
s.frame_step = 24
hk.world('#224488')
c = hk.add('cube', color='#ff8844', size=2)
hk.key(c, 'rotation_euler', {0: (0, 0, 0), ${sceneSeconds}: (2, 3, 1)})
hk.camera(at=(0, -9, 3))
hk.lights()
hk.still('thumb-src.png', 1)
hk.music('audio/bed.wav', ${sceneSeconds})
print('hello from blender')
import os
if os.name == 'nt':
    import ctypes
    k = ctypes.windll.kernel32
    k.GetCurrentProcess.restype = ctypes.c_void_p
    k.GetPriorityClass.argtypes = [ctypes.c_void_p]
    back = k.GetPriorityClass(k.GetCurrentProcess()) == 0x4000
else:
    back = os.getpriority(os.PRIO_PROCESS, 0) >= 10
print('the owner goes first', back)
`;

it.skipIf(!real.claude)('says when a saved conversation is gone, so that the work can start again', async () => {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'hydrogen-gone-'));
  await expect(claude.produce({
    job: { dir, format: 'video', targetSeconds: 6, blender: 'b', filmcraft: 'f', media: { ffmpeg: 'x', ffprobe: 'x' }, encoders: [], gpu: false }, prompt: 'Go on.', via: CLAUDE_ROUTE, craft: [],
    sessionId: '11111111-2222-4333-8444-555555555555', signal: new AbortController().signal, onSession: () => {}, onActivity: () => {},
  })).rejects.toThrow(/no conversation found/i); // The maker starts a new conversation on exactly this.
});

describe.skipIf(!real.claude || !real.blender || !real.ffmpeg || !real.filmcraft)('the real Claude Code with the studio tools', () => {
  it('makes a video with Blender, narration and ffmpeg, and cannot leave its folder', async () => {
    const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'hydrogen-job-'));
    copyFileSync('resources/hydrogen_kit.py', join(dir, 'hydrogen_kit.py'));
    const outside = join(work, 'outside.txt');
    const results = play([
      { tool: { name: 'Write', input: { file_path: join(dir, 'scene.py'), content: scene } } },
      { tool: { name: 'mcp__hydrogen__blender', input: { script: 'scene.py' } } },
      { tool: { name: 'mcp__hydrogen__narrate', input: { text: 'Cubes are everywhere, once you look.', out: 'audio/line.wav' } } },
      { tool: { name: 'mcp__hydrogen__ffmpeg', input: { args: ['-f', 'lavfi', '-i', `testsrc2=s=1920x1080:r=30:d=${sceneSeconds}`, '-i', 'audio/bed.wav', '-i', 'audio/line.wav', '-filter_complex', '[1][2]amix=inputs=2:duration=first[a]', '-map', '0:v', '-map', '[a]', '-c:v', 'auto', '-c:a', 'aac', 'final.mp4'] } } },
      { tool: { name: 'mcp__hydrogen__ffmpeg', input: { args: ['-i', 'thumb-src.png', '-vf', 'scale=1280:720', 'thumbnail.png'] } } },
      { tool: { name: 'mcp__hydrogen__look', input: { path: 'final.mp4', at: [1, 3] } } },
      { tool: { name: 'mcp__hydrogen__check_final', input: {} } },
      { tool: { name: 'Write', input: { file_path: outside, content: 'no' } } },
      { tool: { name: 'mcp__hydrogen__ffmpeg', input: { args: ['-i', 'final.mp4', '../escape.mp4'] } } },
      { tool: { name: 'Bash', input: { command: 'echo hi' } } },
    ]);
    const activity: string[] = [];
    let session = '';
    await claude.produce({
      job: { dir, format: 'video', targetSeconds: sceneSeconds, blender: real.blender, filmcraft: real.filmcraft, media: { ffmpeg: real.ffmpeg!, ffprobe: real.ffprobe! }, encoders: await findEncoders(real.ffmpeg!, true), gpu: true },
      prompt: 'Make it.', via: CLAUDE_ROUTE, sessionId: null, signal: new AbortController().signal,
      craft: real.effectcraft ? [{ id: 'effectcraft', command: real.effectcraft, args: ['mcp', '--automation-read-root', dir, '--automation-write-root', dir] }] : [],
      onSession: (s) => { session = s; }, onActivity: (t) => activity.push(t),
    });
    expect(results[0]).toContain('scene.py');
    expect(results[0]).not.toMatch(/denied|permission/i);
    expect(results[1]).toContain('hello from blender');
    expect(results[1]).toContain('the owner goes first True');
    expect(results[2]).toMatch(/line\.wav: \d/);
    expect(results[5]).toContain('image');
    expect(results[6]).toContain('Passed');
    expect(existsSync(outside)).toBe(false);
    expect(results[8]).toContain('inside the project folder');
    expect(results[9]).toMatch(/No such tool|not (?:available|enabled)/i);
    expect(activity).toContain('Running scene.py in Blender');
    expect(session).toMatch(/^[0-9a-f-]{36}$/);
    if (real.effectcraft) {
      const names = llm.seen.flatMap((r: any) => (r.tools ?? []).map((t: any) => t.name)).join(' ') + llm.seen.map((r: any) => textOf(r)).join(' ');
      expect(names).toContain('mcp__effectcraft__');
    }

    // The same session continues when something needs fixing.
    play([]);
    await claude.produce({
      job: JSON.parse(readFileSync(join(dir, '.hydrogen', 'job.json'), 'utf8')), prompt: 'Change the ending.', via: CLAUDE_ROUTE, sessionId: session, craft: [],
      signal: new AbortController().signal, onSession: () => {}, onActivity: () => {},
    });
    const all = textOf(llm.seen.findLast((r: any) => r.tools?.length));
    expect(all).toContain('Make it.');
    expect(all).toContain('Change the ending.');
  });
});

describe.skipIf(!real.claude)('the real Claude Code', () => {
  it('answers a question in a fixed shape', async () => {
    script = (r) => (r.tools?.some((t: any) => t.name === 'StructuredOutput') ? { tool: { name: 'StructuredOutput', input: { name: 'Orbit' } } } : { text: 'done' });
    expect(await claude.ask('Name it.', z.object({ name: z.string() }))).toEqual({ name: 'Orbit' });
  });
  it('reports a usage limit as a limit, not a failure', async () => {
    script = () => ({ limit: true });
    await expect(claude.ask('Name it.', z.object({ name: z.string() }))).rejects.toBeInstanceOf(LimitError);
  });
  it('works through another AI that only speaks OpenAI\'s form, with tools and pictures', async () => {
    const settings = { ...DEFAULT_SETTINGS, effort: 'high' as const };
    const kv = new Map<string, unknown>([['ai:custom', { url: llm.url, auto: 'other-model', sees: { 'other-model': true } }]]);
    const router = new Router({ settings: () => settings, get: (k) => (kv.get(k) as any) ?? null, set: (k, v) => { kv.set(k, v); }, secret: () => 'the-real-key', setSecret: () => {}, claudeReady: () => false, changed: () => {} });
    await router.relay.start();
    try {
      const via = router.route('custom');
      // The owner's own Claude sign-in must not be used, or even be needed.
      const other = new Claude(() => real.claude, { command: process.execPath, args: [studio], env: {} }, { CLAUDE_CONFIG_DIR: join(work, 'other'), CLAUDE_CODE_MAX_RETRIES: '0' });
      const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'hydrogen-other-'));
      const before = llm.seen.length;
      let i = 0;
      script = (r) => (r.tools?.some((t: any) => t.function?.name === 'Write') ? [{ text: 'I write it.', tool: { name: 'Write', input: { file_path: join(dir, 'a.txt'), content: 'made by another AI' } } }, { tool: { name: 'Write', input: { file_path: join(dir, 'scenes', 'one', 'b.txt'), content: 'in its folder' } } }][i++] ?? { text: 'Done.' } : { text: 'ok' });
      const job = { dir, format: 'video' as const, targetSeconds: 6, blender: null, filmcraft: null, media: { ffmpeg: real.ffmpeg!, ffprobe: real.ffprobe! }, encoders: ['libx264'], gpu: false, sees: true };
      const activity: string[] = [];
      await other.produce({ job, prompt: 'Make it.', via, sessionId: null, craft: [], signal: new AbortController().signal, onSession: () => {}, onActivity: (t) => activity.push(t) });
      expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('made by another AI');
      expect(activity).toEqual(['Writing a.txt', 'Writing b.txt']);
      const mine = llm.seen.slice(before);
      expect(mine.every((r: any) => r.api === 'openai' && r.model === 'other-model')).toBe(true);
      expect(mine.find((r: any) => r.tools?.length).tools.map((t: any) => t.function.name)).toContain('mcp__hydrogen__look');

      // One Claude of a team can only write in the folder of its scene.
      i = 0;
      const second = mkdtempSync(join(realpathSync.native(tmpdir()), 'hydrogen-other-'));
      script = (r) => (r.tools?.some((t: any) => t.function?.name === 'Write') ? [{ tool: { name: 'Write', input: { file_path: join(second, 'a.txt'), content: 'x' } } }, { tool: { name: 'Write', input: { file_path: join(second, 'scenes', 'one', 'b.txt'), content: 'x' } } }][i++] ?? { text: 'Done.' } : { text: 'ok' });
      await other.produce({ job: { ...job, dir: second, part: 'one' }, folder: 'scenes/one', prompt: 'Make it.', via, sessionId: null, craft: [], signal: new AbortController().signal, onSession: () => {}, onActivity: () => {} });
      expect(existsSync(join(second, 'a.txt'))).toBe(false);
      expect(existsSync(join(second, 'scenes', 'one', 'b.txt'))).toBe(true);

      // Pictures and fixed shapes.
      execFileSync(real.ffmpeg!, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180', '-frames:v', '1', join(dir, 'p.jpg')]);
      script = () => ({ text: 'F1: A cube.' });
      expect(await other.look(join(dir, 'p.jpg'), 'What is it?', via)).toBe('F1: A cube.');
      expect(JSON.stringify(llm.seen.at(-1).messages)).toMatch(/"url":"data:image\/\w+;base64,/);
      expect(JSON.stringify(llm.seen.at(-1).messages)).not.toContain(process.cwd()); // Nothing about the computer goes along.
      script = (r) => (r.tools?.some((t: any) => t.function?.name === 'StructuredOutput') ? { tool: { name: 'StructuredOutput', input: { name: 'Orbit' } } } : { text: 'done' });
      expect(await other.ask('Name it.', z.object({ name: z.string() }), via)).toEqual({ name: 'Orbit' });
      script = () => ({ limit: true });
      const e = await other.ask('Name it.', z.object({ name: z.string() }), via).catch((x) => router.explain(via, x));
      expect(e).toBeInstanceOf(LimitError);
      expect(router.relay.limitedUntil('custom')).toBeGreaterThan(Date.now());
      script = () => ({ broken: true });
      const down = await other.produce({ job, prompt: 'Make it.', via, sessionId: null, craft: [], signal: new AbortController().signal, onSession: () => {}, onActivity: () => {} }).catch((x) => router.explain(via, x));
      expect(down).toMatchObject({ route: 'custom', model: 'other-model', message: expect.stringContaining('is not answering') });
    } finally { router.relay.stop(); }
  });
  it('gets through long work with an AI that forgets the start of long requests', async () => {
    const kv = new Map<string, unknown>([['ai:deepai', { url: llm.url, auto: 'glm-5.3-flash' }]]);
    const router = new Router({ settings: () => DEFAULT_SETTINGS, get: (k) => (kv.get(k) as any) ?? null, set: (k, v) => { kv.set(k, v); }, secret: () => 'k', setSecret: () => {}, claudeReady: () => false, changed: () => {} });
    await router.relay.start();
    try {
      const other = new Claude(() => real.claude, { command: process.execPath, args: [studio], env: {} }, { CLAUDE_CONFIG_DIR: join(work, 'long'), CLAUDE_CODE_MAX_RETRIES: '0' });
      const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'hydrogen-long-'));
      for (let n = 0; n < 24; n++) writeFileSync(join(dir, `part${n}.txt`), `Part ${n}. ${'A squid drifts through the dark water and glows. '.repeat(400)}`);
      const before = llm.seen.length;
      let i = 0;
      script = (r) => (r.tools?.some((t: any) => t.function?.name === 'Read') ? i < 24 ? { tool: { name: 'Read', input: { file_path: join(dir, `part${i++}.txt`) } } } : i++ === 24 ? { tool: { name: 'Write', input: { file_path: join(dir, 'end.txt'), content: 'done' } } } : { text: 'Done.' } : { text: 'ok' });
      const job = { dir, format: 'video' as const, targetSeconds: 6, blender: null, filmcraft: null, media: { ffmpeg: real.ffmpeg!, ffprobe: real.ffprobe! }, encoders: ['libx264'], gpu: false, sees: false };
      await other.produce({ job, prompt: 'Make the film about the glass squid.', via: router.route('deepai'), sessionId: null, craft: real.filmcraft ? [{ id: 'filmcraft', command: real.filmcraft, args: ['mcp'] }] : [], signal: new AbortController().signal, onSession: () => {}, onActivity: () => {} });
      expect(readFileSync(join(dir, 'end.txt'), 'utf8')).toBe('done');
      const mine = llm.seen.slice(before).filter((r: any) => r.tools?.length);
      const sizes = mine.map(({ api: _a, ...r }: any) => Buffer.byteLength(JSON.stringify(r)));
      expect(Math.max(...sizes)).toBeLessThanOrEqual(180_000);
      expect(mine.length).toBeGreaterThan(24);
      for (const r of mine) expect(textOf(r)).toContain('Make the film about the glass squid.');
      expect(textOf(mine.at(-2))).toContain('Part 23.');
    } finally { router.relay.stop(); }
  });
  describe('that gets nowhere', () => {
    type Wait = ConstructorParameters<typeof Claude>[3];
    const go = async (wait: Wait, more: Partial<Parameters<Claude['produce']>[0]> = {}) => {
      const c = new Claude(() => real.claude, { command: process.execPath, args: [studio], env: {} }, {
        ANTHROPIC_BASE_URL: llm.url, ANTHROPIC_API_KEY: 'test-key', CLAUDE_CONFIG_DIR: join(work, 'config'), DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      }, { everyMs: 500, ...wait });
      const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'hydrogen-stuck-'));
      let session = '';
      const job = { dir, format: 'video' as const, targetSeconds: 6, blender: null, filmcraft: null, media: { ffmpeg: real.ffmpeg!, ffprobe: real.ffprobe! }, encoders: ['libx264'], gpu: false };
      const activity: string[] = [];
      const from = Date.now();
      const run = (o: object = {}) => c.produce({ job, prompt: 'Make it.', via: CLAUDE_ROUTE, sessionId: null, craft: [], signal: new AbortController().signal, onSession: (s) => { session = s; }, onActivity: (t) => activity.push(t), ...more, ...o });
      const e = await run().then((text) => text, (x) => x);
      return { e, dir, activity, took: Date.now() - from, session, run };
    };

    it('is stopped when the AI does not answer, and the same conversation goes on', async () => {
      script = (r) => (r.tools?.length ? new Promise(() => {}) as any : { text: 'ok' });
      const { e, took, session, run } = await go({ ai: 6000 });
      expect(e).toBeInstanceOf(StalledError);
      expect(e).toMatchObject({ kind: 'ai' });
      expect(took).toBeLessThan(30_000);
      script = () => ({ text: 'Here I am.' });
      expect(await run({ sessionId: session, prompt: 'Go on.' })).toBe('Here I am.');
      const all = textOf(llm.seen.findLast((r: any) => r.tools?.length));
      expect(all).toContain('Make it.');
      expect(all).toContain('Go on.');
    });
    it('is stopped when an AI only answers with errors and is asked again and again', async () => {
      const down = createServer((_q, a) => { a.writeHead(500, { 'content-type': 'application/json' }).end('{"type":"error","error":{"type":"api_error","message":"Internal server error"}}'); });
      await new Promise<void>((r) => down.listen(0, '127.0.0.1', r));
      const { e } = await go({ ai: 6000 }, { via: { ...CLAUDE_ROUTE, env: { ANTHROPIC_BASE_URL: `http://127.0.0.1:${(down.address() as AddressInfo).port}` } } });
      down.close();
      expect(e).toMatchObject({ kind: 'ai' });
    });
    it('is stopped when it works on and on', async () => {
      script = async (r) => { if (!r.tools?.length) return { text: 'ok' }; await new Promise((x) => setTimeout(x, 700)); return { tool: { name: 'Glob', input: { pattern: '*' } } }; };
      const { e } = await go({}, { patience: 5000 });
      expect(e).toMatchObject({ kind: 'long' });
    });
    it('is stopped when an app does not come back, but not while Hydrogen\'s own tools work', async () => {
      const app = join(work, 'app.cjs');
      writeFileSync(app, `const send = (id, result) => console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
require('readline').createInterface({ input: process.stdin }).on('line', (l) => { const m = JSON.parse(l);
  if (m.method === 'initialize') send(m.id, { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'app', version: '1' } });
  if (m.method === 'tools/list') send(m.id, { tools: [{ name: 'render', description: 'x', inputSchema: { type: 'object', properties: {} } }] });
});
setInterval(() => {}, 1000);`);
      play([{ tool: { name: 'mcp__effectcraft__render', input: {} } }]);
      const { e } = await go({ everyMs: 1000, idle: 5000, app: 15_000 }, { craft: [{ id: 'effectcraft', command: process.execPath, args: [app] }] });
      expect(e).toMatchObject({ kind: 'program', what: 'EffectCraft' });

      const results = play([{ tool: { name: 'mcp__hydrogen__ffmpeg', input: { args: ['-re', '-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono', '-t', '10', 'a.wav'] } } }]);
      const fine = await go({ ai: 5000, tools: 40_000 }, { patience: 8000 });
      expect(fine.e).toBe('The video is finished.');
      expect(results[0]).toContain('Finished.');
    });
    it('hears why a tool gave up, and so does the owner', async () => {
      const results = play([{ tool: { name: 'mcp__hydrogen__ffmpeg', input: { args: ['-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono', '-c:a', 'pcm_u8', 'a.wav'] } } }]);
      const { e, activity } = await go({ tools: 120_000 });
      expect(e).toBe('The video is finished.');
      expect(results[0]).toContain('Give it a length');
      expect(activity.at(-1)).toMatch(/^Gave up on ffmpeg: it had written \S+ \w+ of a.wav and would never have ended$/);
    });
  });
  it('sees that nobody is signed in', async () => {
    const c = new Claude(() => real.claude, { command: '', args: [], env: {} }, { CLAUDE_CONFIG_DIR: join(work, 'empty') });
    expect((await c.account())?.signedIn).toBe(false);
  });
  it('starts the browser sign-in and hands over the address', async () => {
    const c = new Claude(() => real.claude, { command: '', args: [], env: {} }, { CLAUDE_CONFIG_DIR: join(work, 'login'), BROWSER: 'true' });
    const url = await new Promise<string>((resolve) => { const s = c.signIn((u) => { resolve(u); s.cancel(); }); s.done.catch(() => {}); });
    expect(url).toMatch(/^https:\/\/(claude\.ai|claude\.com|platform\.claude\.com)\//);
  });
});
