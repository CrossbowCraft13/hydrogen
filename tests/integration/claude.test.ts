import { build } from 'esbuild';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Claude } from '../../src/main/agents/claude';
import { LimitError } from '../../src/main/agents/errors';
import { findEncoders } from '../../src/main/studio/hardware';
import { startLlm, textOf } from '../mocks/llm.mjs';
import { real } from './find';

const work = mkdtempSync(join(realpathSync.native(tmpdir()), 'hydrogen-claude-'));
const studio = join(work, 'studio.cjs');
type Step = { tool?: { name: string; input: unknown }; text?: string; limit?: boolean };
let script: (r: any) => Step = () => ({ text: 'ok' });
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
`;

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
      prompt: 'Make it.', model: 'sonnet', sessionId: null, signal: new AbortController().signal,
      craft: real.effectcraft ? [{ id: 'effectcraft', command: real.effectcraft, args: ['mcp', '--automation-read-root', dir, '--automation-write-root', dir] }] : [],
      onSession: (s) => { session = s; }, onActivity: (t) => activity.push(t),
    });
    expect(results[0]).toContain('scene.py');
    expect(results[0]).not.toMatch(/denied|permission/i);
    expect(results[1]).toContain('hello from blender');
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
      job: JSON.parse(readFileSync(join(dir, '.hydrogen', 'job.json'), 'utf8')), prompt: 'Change the ending.', model: 'sonnet', sessionId: session, craft: [],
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
    expect(await claude.ask('Name it.', z.object({ name: z.string() }), 'sonnet')).toEqual({ name: 'Orbit' });
  });
  it('reports a usage limit as a limit, not a failure', async () => {
    script = () => ({ limit: true });
    await expect(claude.ask('Name it.', z.object({ name: z.string() }), 'sonnet')).rejects.toBeInstanceOf(LimitError);
  });
  it('sees that nobody is signed in', async () => {
    const c = new Claude(() => real.claude, { command: '', args: [], env: {} }, { CLAUDE_CONFIG_DIR: join(work, 'empty') });
    expect((await c.account()).signedIn).toBe(false);
  });
  it('starts the browser sign-in and hands over the address', async () => {
    const c = new Claude(() => real.claude, { command: '', args: [], env: {} }, { CLAUDE_CONFIG_DIR: join(work, 'login'), BROWSER: 'true' });
    const url = await new Promise<string>((resolve) => { const s = c.signIn((u) => { resolve(u); s.cancel(); }); s.done.catch(() => {}); });
    expect(url).toMatch(/^https:\/\/(claude\.ai|claude\.com|platform\.claude\.com)\//);
  });
});
