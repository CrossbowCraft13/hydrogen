import { appendFileSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Claude } from '../../src/main/agents/claude';
import { SignedOutError } from '../../src/main/agents/errors';
import { Hermes } from '../../src/main/agents/hermes';
import { run } from '../../src/main/proc';
import { findHardware } from '../../src/main/studio/hardware';
import { fetchFootage, findFootage, reach, rulesOf } from '../../src/main/studio/footage';
import { probe } from '../../src/main/studio/media';
import { Tools } from '../../src/main/tools';
import { DEFAULT_SETTINGS } from '../../src/shared/types';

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
  it.concurrent('installs Blender, yt-dlp and the craft apps, with voices', async () => {
    expect(await tools.installStudio()).toEqual({ failed: [] });
    share('HYDROGEN_BLENDER', tools.blender()!);
    share('HYDROGEN_YTDLP', tools.ytdlp()!);
    share('HYDROGEN_CRAFT_DIR', tools.craft.map((c) => tools.craftCli(c.id)).filter(Boolean).map((p) => dirname(p!)).join(';'));
    await tools.installVoices(); // Does nothing when they are here, and says why when they are not.
    const voices = await run(tools.craftCli('filmcraft')!, ['exec', 'tts.voices', '--compact'], {});
    expect(JSON.parse(voices.stdout).voices.filter((v: { id: string; installed: boolean }) => v.installed && v.id.startsWith('kokoro')).length).toBeGreaterThan(0);
    console.log(await findHardware(join(process.cwd(), 'vendor', 'ffmpeg', 'ffmpeg.exe'), tools.blender(), true));
  });
  it('finds footage that is free to reuse, and downloads a piece of it', async () => {
    const vendor = join(process.cwd(), 'vendor', 'ffmpeg');
    const media = { ffmpeg: join(vendor, 'ffmpeg.exe'), ffprobe: join(vendor, 'ffprobe.exe') };
    const net = reach(tools.ytdlp()!, media);
    const rules = rulesOf(DEFAULT_SETTINGS);
    // YouTube often turns away machines in data centers, so its answer is only for the log.
    const { found, problems } = await findFootage(net, 'jellyfish', rules);
    console.log(found, problems);
    expect(problems.filter((p) => p.startsWith('Wikimedia'))).toEqual([]); // Its own words, when it could not be searched.
    const commons = found.filter((f) => f.url.startsWith('https://commons.wikimedia.org/'));
    expect(commons.length).toBeGreaterThan(0);
    const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'hydrogen-footage-'));
    const { encoders } = await findHardware(media.ffmpeg, null, false);
    const c = await fetchFootage(net, { dir, media, encoders, targetSeconds: 60, links: [], rules }, { url: commons[0].url, seconds: 4 });
    console.log(c);
    expect(c.license).toMatch(/^(CC0|CC BY|Public domain)/);
    expect((await probe(media, join(dir, c.file))).video).toBeTruthy();
    const y = found.find((f) => f.url.startsWith('https://www.youtube.com/'));
    if (y) console.log('YouTube:', await fetchFootage(net, { dir, media, encoders, targetSeconds: 60, links: [], rules }, { url: y.url, seconds: 4 }).catch((e) => (e as Error).message));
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
