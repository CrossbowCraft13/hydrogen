import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Claude } from '../../src/main/agents/claude';
import { SignedOutError } from '../../src/main/agents/errors';
import { Hermes } from '../../src/main/agents/hermes';
import { run } from '../../src/main/proc';
import { findHardware } from '../../src/main/studio/hardware';
import { Tools } from '../../src/main/tools';

/** The app's own installers, on a clean Windows machine, against the real download sites. */
const home = process.env.HYDROGEN_TOOLS ?? join(process.env.RUNNER_TEMP ?? '.', 'hydrogen-tools');
const craft = JSON.parse(readFileSync('resources/craft.json', 'utf8'));
const tools = new Tools(home, Array.isArray(craft) ? craft : craft.apps, () => {});
const share = (k: string, v: string) => { console.log(`${k}=${v}`); if (process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, `${k}=${v}\n`); };

describe.skipIf(process.platform !== 'win32')('a clean Windows computer', () => {
  it.concurrent('installs Claude Code and offers its sign-in', async () => {
    await tools.installClaude();
    share('HYDROGEN_CLAUDE', tools.claude()!);
    const claude = new Claude(tools.claude, { command: process.execPath, args: [], env: {} });
    expect((await claude.account())?.signedIn).toBe(false);
    const url = await new Promise<string>((ok, no) => { const s = claude.signIn((u) => { ok(u); s.cancel(); }); s.done.catch(no); });
    expect(new URL(url).hostname).toMatch(/(claude\.ai|claude\.com|anthropic\.com)$/);
  });
  it.concurrent('installs Blender and the craft apps, with voices', async () => {
    expect(await tools.installStudio()).toEqual({ failed: [] });
    share('HYDROGEN_BLENDER', tools.blender()!);
    share('HYDROGEN_CRAFT_DIR', tools.craft.map((c) => tools.craftCli(c.id)).filter(Boolean).map((p) => dirname(p!)).join(';'));
    const voices = await run(tools.craftCli('filmcraft')!, ['exec', 'tts.voices', '--compact'], {});
    expect(JSON.parse(voices.stdout).voices.filter((v: { id: string; installed: boolean }) => v.installed && v.id.startsWith('kokoro')).length).toBeGreaterThan(0);
    console.log(await findHardware(join(process.cwd(), 'vendor', 'ffmpeg', 'ffmpeg.exe'), tools.blender(), true));
  });
  it('installs Hermes and connects it to Claude', async () => {
    await tools.installHermes().catch((e) => { console.error((e as Error).cause); throw e; }); // The installer's own words, for the log of the test run.
    share('HYDROGEN_HERMES', tools.hermes()!);
    const hermes = new Hermes(tools.hermes, join(home, 'hermes-home'), tools.claude);
    await hermes.configure();
    // Nobody is signed in on this machine, so getting exactly this far is the proof.
    const e = await hermes.ask('Say hi', z.object({ hi: z.string() })).catch((x) => x);
    console.log('Hermes without a sign-in:', String(e));
    expect(e).toBeInstanceOf(SignedOutError);
  });
});
