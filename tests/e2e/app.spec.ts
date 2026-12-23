import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { real } from '../integration/find';
import { startGoogle } from '../mocks/google.mjs';
import { startLlm, textOf } from '../mocks/llm.mjs';

/*
 * The whole app through its window: setup, a first video, a change, approval, publishing, learning.
 * Claude Code, Hermes, Blender, FilmCraft and ffmpeg are the real programs.
 * Only the AI models' words and Google's servers are stand-ins.
 */

const SECONDS = 46;
const home = mkdtempSync(join(tmpdir(), 'hydrogen-e2e-'));
const shots = process.env.HYDROGEN_SHOTS;
const exe = process.env.HYDROGEN_EXE;
let app: ElectronApplication;
let page: Page;
let google: Awaited<ReturnType<typeof startGoogle>>;
let llm: Awaited<ReturnType<typeof startLlm>>;

const scene = `import hydrogen_kit as hk
hk.setup(seconds=2, scale=1, samples=2, engine='cycles', fps=12)
hk.world('#04121f', '#0b3a52')
hk.add('sphere', at=(0, 0, 1), color='#7fe3ff', size=1.1, mat=hk.material('#7fe3ff', glow=1.5))
hk.title('Glass squid', at=(0, 0, 3))
hk.camera(at=(0, -9, 2.4), look=(0, 0, 1.8))
hk.lights()
hk.still('still.png', 1)
hk.music('audio/bed.wav', ${SECONDS}, bpm=80)
`;
const steps = [
  { name: 'Write', input: (dir: string) => ({ file_path: join(dir, 'scene.py'), content: scene }) },
  { name: 'mcp__hydrogen__blender', input: () => ({ script: 'scene.py' }) },
  { name: 'mcp__hydrogen__narrate', input: () => ({ text: 'Far below the light, a squid made of glass is hiding in plain sight.', out: 'audio/line.wav' }) },
  { name: 'mcp__hydrogen__ffmpeg', input: () => ({ args: ['-loop', '1', '-framerate', '24', '-i', 'still.png', '-i', 'audio/bed.wav', '-i', 'audio/line.wav', '-filter_complex', `[0]scale=2200:-2,crop=1920:1080:x='(iw-ow)/2+60*sin(t/2)':y='(ih-oh)/2+30*cos(t/3)'[v];[2]adelay=500:all=1,apad[n];[1][n]amix=inputs=2:duration=first[a]`, '-map', '[v]', '-map', '[a]', '-t', String(SECONDS), '-c:v', 'auto', '-c:a', 'aac', 'final.mp4'] }) },
  { name: 'mcp__hydrogen__ffmpeg', input: () => ({ args: ['-i', 'still.png', '-vf', 'scale=1280:720', 'thumbnail.png'] }) },
  { name: 'mcp__hydrogen__check_final', input: () => ({}) },
];
const ideas = ['Glass squid hiding in plain sight', 'Volcano plumbing explained with marbles', 'Desert ants navigating polarised skies', 'Suspension bridges humming secret songs'];
let planned = 0;
let looked = 0;
let checks: string[] = [];

/** Plays both models. Claude's turn is found by counting its tool results since the last instruction. */
function model(r: any) {
  const all = textOf(r);
  if (r.tools?.some((t: any) => t.name === 'StructuredOutput')) {
    return { tool: { name: 'StructuredOutput', input: {
      name: 'Midnight Zone', description: 'Short true stories from the deepest water on Earth. New animals every week.', keywords: ['deep sea', 'ocean animals', 'marine biology'],
      avatarSvg: '<svg viewBox="0 0 800 800"><rect width="800" height="800" fill="#04121f"/><circle cx="400" cy="360" r="170" fill="#7fe3ff"/><path d="M280 420v220M360 450v240M440 450v240M520 420v220" stroke="#7fe3ff" stroke-width="34" stroke-linecap="round"/></svg>',
      bannerSvg: '<svg viewBox="0 0 2560 1440"><rect width="2560" height="1440" fill="#04121f"/><circle cx="1280" cy="720" r="190" fill="#7fe3ff"/><circle cx="800" cy="640" r="30" fill="#2b8fb3"/><circle cx="1800" cy="820" r="44" fill="#2b8fb3"/></svg>',
    } } };
  }
  if (r.api === 'openai') {
    if (!r.tools?.length) return { text: 'Channel work' };
    if (all.includes('What 12 frames from start to end show')) expect(all).toContain('The last six frames look alike.');
    const ask = String(r.messages.findLast((m: any) => m.role === 'user') ? textOf({ messages: [r.messages.findLast((m: any) => m.role === 'user')] }) : '');
    const j = (o: unknown) => ({ text: JSON.stringify(o) });
    if (ask.includes('Decide the next video')) { const title = ideas[planned++ % ideas.length]; return j({ title, format: 'video', hook: 'A light blinks in the dark', premise: `${title}, told as one continuous journey.`, beats: ['The dark', 'The reveal', 'Why it works'], style: 'Deep blue, glowing glass, slow camera', targetSeconds: SECONDS, whyItShouldWork: 'It is a mystery with a clear answer.' }); }
    if (ask.includes('The video is finished')) return j({ title: /Working title: (.*)/.exec(ask)![1], description: 'How an animal made of glass disappears.', tags: ['deep sea', 'squid'], categoryId: '27', realisticSyntheticContent: false });
    if (ask.includes('Study the results')) return j({ lessons: [{ text: 'Openings with a single light in the dark keep people watching.', evidence: 'One video, weak evidence.' }], retireLessonIds: [], strategy: { postsPerWeek: 4, bestHour: 18, focus: 'Hidden animals.', formatMix: 'Mostly videos' }, tellTheOwner: { title: 'Four videos a week', body: 'The first video held attention well, so the channel moves from three to four posts a week.' } });
    return j({ score: 6, strengths: ['Strong color'], improvements: ['Move the camera closer for the reveal', 'Add particles so the water has depth'] });
  }
  if (all.includes('12 frames of one animated video')) { looked += JSON.stringify(r.messages).includes('"type":"image"') ? 1 : 0; return { text: 'A glowing glass squid in deep blue water. The last six frames look alike.' }; }
  if (!r.tools?.some((t: any) => t.name === 'Write')) return { text: 'ok' };
  const results: any[] = [];
  let since = 0;
  for (const m of r.messages) for (const b of Array.isArray(m.content) ? m.content : [{ type: 'text', text: m.content }]) {
    if (b.type !== 'tool_result') { /* counted below */ } else {
      results.push(b);
      // A call that failed or was cut off by a restart is made again.
      if (!b.is_error && !/interrupted/i.test(JSON.stringify(b.content))) since++;
    }
    if (b.type === 'text' && m.role === 'user' && /asks for this change/.test(b.text)) since = 0;
  }
  const last = JSON.stringify(results.at(-1)?.content ?? '');
  if (/Passed|Not ready/.test(last)) checks.push(last);
  const changing = all.includes('asks for this change');
  if (changing && since === 0) return { tool: { name: 'mcp__hydrogen__check_final', input: {} } };
  if (changing) return { text: 'Changed.' };
  const dir = /(?:full paths inside this folder: |Primary working directory: |working directory: )([^\n]+)/.exec(all)![1].trim();
  const s = steps[since];
  return s ? { tool: { name: s.name, input: s.input(dir) } } : { text: 'The video is finished.' };
}

const shot = async (name: string) => { if (shots) { mkdirSync(shots, { recursive: true }); await page.waitForTimeout(700); await page.screenshot({ path: join(shots, `${name}.png`) }); } };
const next = async () => {
  const before = await page.getByRole('heading', { level: 1 }).innerText();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).not.toHaveText(before, { timeout: 30_000 });
};

async function launch() {
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    HYDROGEN_CLAUDE: real.claude!, HYDROGEN_HERMES: real.hermes!, HYDROGEN_BLENDER: real.blender!, HYDROGEN_CRAFT_DIR: process.env.HYDROGEN_CRAFT_DIR ?? dirname(real.filmcraft!),
    HYDROGEN_TEST: JSON.stringify({
      home, google: google.endpoints, hermesReady: true,
      claudeEnv: { ANTHROPIC_BASE_URL: llm.url, ANTHROPIC_API_KEY: 'test-key', CLAUDE_CONFIG_DIR: join(home, 'claude'), DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
    }),
  };
  app = await electron.launch({ ...(exe ? { executablePath: exe } : {}), args: [...(exe ? [] : ['.']), ...(process.platform === 'linux' ? ['--no-sandbox', '--password-store=basic'] : [])], env });
  page = await app.firstWindow();
  page.on('pageerror', (e) => { throw e; });
}

test.skip(!real.claude || !real.hermes || !real.blender || !real.filmcraft, 'needs the real programs');

test.beforeAll(async () => {
  google = await startGoogle();
  google.state.multi = true;
  google.state.channel = { id: 'UC1', title: 'Untitled', description: '' };
  llm = await startLlm(model);
  standIn(join(home, 'hermes'));
  await launch();
});
/** Points one channel's Hermes at the stand-in model. */
function standIn(h: string) {
  mkdirSync(h, { recursive: true });
  for (const [k, v] of [['model.provider', 'custom'], ['model.base_url', `${llm.url}/v1`], ['model.default', 'mock'], ['model.api_key', 'x']]) execFileSync(real.hermes!, ['config', 'set', k, v], { env: { ...process.env, HERMES_HOME: h } });
}
test.afterAll(async () => { await app?.close(); google?.close(); llm?.close(); });

test('from first start to a channel that runs itself', async () => {
  test.setTimeout(1_000_000);

  await test.step('startup and look', async () => {
    await expect(page.getByRole('img', { name: 'Hydrogen' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Pick your color' })).toBeVisible({ timeout: 15_000 });
    await page.getByRole('radio', { name: 'Teal' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-accent', 'teal');
    await next();
  });

  await test.step('Claude and Hermes', async () => {
    await page.getByRole('button', { name: /Sign in with Claude|Set up Hermes/ }).click();
    await expect(page.getByText('Hermes is ready.')).toBeVisible({ timeout: 60_000 });
    await next();
    await next(); // Language
    await expect(page.getByRole('radio', { name: /Manual, recommended/ })).toBeChecked();
    await next();
  });

  await test.step('YouTube', async () => {
    await page.locator('input[type=file]').setInputFiles({ name: 'wrong.json', mimeType: 'application/json', buffer: Buffer.from('{"web":{}}') });
    await expect(page.getByRole('alert')).toContainText('not the right file');
    await page.locator('input[type=file]').setInputFiles({ name: 'client.json', mimeType: 'application/json', buffer: Buffer.from('{"installed":{"client_id":"id","client_secret":"s"}}') });
    await page.getByRole('button', { name: 'Continue with Google' }).click();
    await expect(page.getByText('12 subscribers')).toBeVisible({ timeout: 15_000 });
    await next();
  });

  await test.step('identity', async () => {
    await page.getByRole('button', { name: 'Let Claude create it all' }).click();
    await page.getByRole('textbox', { name: 'What is the channel about?' }).fill('Strange deep sea animals');
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue('Midnight Zone', { timeout: 60_000 });
    await expect(page.getByRole('img', { name: 'Banner' })).toBeVisible();
    await shot('identity');
    await next();
    await expect(page.getByRole('heading', { name: 'One thing only YouTube can do' })).toBeVisible();
    expect(google.state.branding.brandingSettings.channel.description).toContain('deepest water');
    expect(google.state.banners).toBe(1);
    google.state.channel.title = 'Midnight Zone';
    await next();
  });

  await test.step('topic, rhythm and start', async () => {
    await expect(page.getByRole('textbox', { name: 'What the channel is about' })).toHaveValue('Strange deep sea animals');
    await page.getByRole('textbox', { name: 'What the channel is about' }).fill('True animated stories about strange deep sea animals. Calm and a little funny.');
    await next();
    await page.getByRole('radio', { name: 'Videos', exact: true }).click();
    await expect(page.getByText('Short length')).toBeHidden();
    await next();
    await shot('ready');
    await page.getByRole('button', { name: /Start Hydrogen|Install and start/ }).click();
    const rest = page.getByRole('button', { name: 'Start without the rest' });
    await expect(rest.or(page.getByRole('button', { name: 'Settings' }))).toBeVisible({ timeout: 120_000 });
    if (await rest.isVisible()) await rest.click();
  });

  await test.step('the first video is made and waits', async () => {
    await expect(page.getByRole('heading', { name: /Hermes is choosing|Claude is making/ })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole('heading', { name: 'Claude is making the video' })).toBeVisible({ timeout: 90_000 });
    await expect(page.getByRole('group', { name: /^Idea, Hermes, 100%/ })).toBeVisible();
    await expect(page.getByRole('group', { name: /^Scenes, Claude, about \d+%/ })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole('progressbar', { name: 'Whole video' })).toBeVisible();
    await shot('making');
    await expect(page.getByText('Finished and waiting for you.')).toBeVisible({ timeout: 300_000 });
    expect(checks.at(-1)).toContain('Passed');
    expect(looked).toBe(1);
    expect(google.state.uploads).toHaveLength(0);
    await shot('waiting');
    await page.getByRole('button', { name: 'Notifications, 1 new' }).click();
    await expect(page.getByText('A video is ready for you')).toBeVisible();
    await page.getByRole('region', { name: 'Notifications' }).getByRole('button', { name: 'Review' }).click();
    const video = page.getByRole('dialog').locator('video');
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.duration), { timeout: 20_000 }).toBeGreaterThan(SECONDS - 1);
    await video.evaluate((v: HTMLVideoElement) => { v.currentTime = 30; });
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState >= 2 && !v.seeking)).toBe(true);
    await shot('review');
  });

  await test.step('the showcase plays the finished video', async () => {
    await page.getByRole('button', { name: 'Close' }).click();
    const show = page.getByRole('complementary', { name: 'Showcase' });
    await expect.poll(() => show.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 20_000 }).toBeGreaterThan(.2);
  });

  await test.step('a nudge for the next video', async () => {
    await page.getByRole('button', { name: /^Nudge/ }).click();
    await page.getByRole('textbox', { name: 'Nudge the next videos' }).fill('Something with volcanoes');
    await page.keyboard.press('Enter');
    await expect(page.getByText('Waiting for the next plan', { exact: false })).toBeVisible();
    await shot('nudge');
    await page.keyboard.press('Escape');
    await page.getByRole('main').getByRole('button', { name: 'Review' }).click();
  });

  await test.step('a change, then approval', async () => {
    await page.getByRole('button', { name: 'Ask for a change' }).click();
    await page.getByRole('textbox', { name: 'What should change?' }).fill('Make the ending faster');
    await page.getByRole('button', { name: 'Send to Claude' }).click();
    await expect(page.getByText('Finished and waiting for you.')).toBeHidden({ timeout: 10_000 });
    await expect(page.getByText('Finished and waiting for you.')).toBeVisible({ timeout: 120_000 });
    await page.getByRole('main').getByRole('button', { name: 'Review' }).click();
    await page.getByRole('textbox', { name: 'Title' }).fill('The squid made of glass');
    await page.getByRole('button', { name: 'Approve and publish' }).click();
    await expect.poll(() => google.state.videos.size, { timeout: 60_000 }).toBe(1);
    expect(google.state.videos.get('vid1')).toMatchObject({ snippet: { title: 'The squid made of glass' }, status: { privacyStatus: 'public', selfDeclaredMadeForKids: false } });
  });

  await test.step('automatic mode keeps going after a restart', async () => {
    await page.getByRole('radio', { name: 'Automatic' }).first().click();
    await expect(page.getByRole('heading', { name: 'Claude is making the video' })).toBeVisible({ timeout: 120_000 });
    await app.close();
    await launch();
    await expect(page.getByRole('heading', { name: 'Pick your color' })).toBeHidden();
    await expect(page.getByRole('heading', { name: /The next video is ready and goes out/ })).toBeVisible({ timeout: 300_000 });
    expect(google.state.uploads).toHaveLength(2);
    expect(google.state.videos.get('vid2').status.privacyStatus).toBe('private');
    const plans = llm.seen.filter((r: any) => textOf(r).includes('Decide the next video'));
    expect(textOf(plans[0])).not.toContain('volcanoes');
    expect(plans.some((r: any) => textOf(r).includes('- Something with volcanoes'))).toBe(true);
    await page.getByRole('button', { name: /^Nudge/ }).click();
    await expect(page.getByText('Used for 1 of 3 videos')).toBeVisible();
    await page.keyboard.press('Escape');
    expect(llm.seen.some((r: any) => r.api === 'anthropic' && textOf(r).includes('Move the camera closer for the reveal'))).toBe(true);
    await expect(page.getByRole('tab', { name: /Views/ })).toBeVisible();
    await shot('dashboard');
  });

  await test.step('advanced view', async () => {
    await page.getByRole('radio', { name: 'Advanced' }).click();
    const web = page.getByRole('region', { name: 'Live connections' });
    await expect(web).toBeVisible();
    await web.getByRole('button', { name: /^Blender/ }).hover({ force: true }); // It floats until it is pointed at.
    await web.getByRole('button', { name: /^Blender/ }).click();
    await expect(web.getByRole('button', { name: /^Blender/ })).toHaveAttribute('aria-pressed', 'true');
    await expect(web.getByText(/\d+ calls?/)).toBeVisible();
    await expect(page.getByText(/Claude to Blender/).first()).toBeAttached();
    await expect(page.getByRole('meter', { name: 'Memory' })).toBeAttached();
    await shot('advanced');
    await page.getByRole('radio', { name: 'Simple' }).click();
    await expect(web).toBeHidden();
  });

  await test.step('posted videos and their numbers', async () => {
    google.state.others = [{ id: 'old1', title: 'Made by hand', views: 5400, at: Date.now() - 9e8 }, { id: 'old2', title: 'An older one', views: 900, at: Date.now() - 19e8 }];
    await page.getByRole('button', { name: 'Posted' }).click();
    await expect(page.getByText('3 posts')).toBeVisible({ timeout: 20_000 });
    const post = page.getByRole('listitem').filter({ hasText: 'Made by hand' });
    await expect(post.getByText('Engagement')).toBeHidden();
    await post.hover();
    await expect(post.getByText('Engagement')).toBeVisible();
    await expect(post.getByRole('img', { name: /Hydrogen score \d+ of 100/ })).toBeVisible();
    await shot('posted');
    await page.getByRole('radio', { name: 'Shorts' }).click();
    await expect(page.getByText('Nothing of this kind is posted yet.')).toBeVisible();
    await page.getByRole('button', { name: 'Back to the dashboard' }).click();
  });

  await test.step('a second channel works next to the first', async () => {
    const main = () => page.getByRole('tab', { name: 'Midnight Zone' });
    await page.getByRole('button', { name: 'Add a channel' }).click();
    await expect(page.getByRole('heading', { name: 'Connect your YouTube channel' })).toBeVisible();
    standIn(join(home, 'channels', readdirSync(join(home, 'channels'))[0], 'hermes'));
    await page.getByRole('button', { name: 'Continue with Google' }).click();
    await expect(page.getByRole('alert')).toContainText('already in Hydrogen');
    expect(google.state.revokes).toBe(0);
    google.state.channel = { id: 'UC2', title: 'Tiny Robots', description: '' };
    await page.getByRole('button', { name: 'Continue with Google' }).click();
    await expect(page.getByRole('tab', { name: /Tiny Robots/ })).toHaveAttribute('aria-selected', 'true', { timeout: 15_000 });
    // The first channel is there all along, and setup waits where it was left.
    await main().click();
    await expect(page.getByRole('heading', { name: /The next video is ready/ })).toBeVisible();
    await page.getByRole('tab', { name: /Tiny Robots/ }).click();
    await next(); await next(); await next();
    await page.getByRole('textbox', { name: 'What the channel is about' }).fill('Little robots that repair things nobody notices.');
    await next(); await next(); await next();
    await shot('second-ready');
    await page.getByRole('button', { name: /Start Hydrogen|Install and start/ }).click();
    const rest = page.getByRole('button', { name: 'Start without the rest' });
    await expect(rest.or(page.getByRole('button', { name: 'Settings' }))).toBeVisible({ timeout: 120_000 });
    if (await rest.isVisible()) await rest.click();
    await expect(page.getByRole('heading', { name: 'Claude is making the video' })).toBeVisible({ timeout: 120_000 });
    await shot('second-channel');
    await main().click();
    await expect(page.getByRole('heading', { name: /The next video is ready/ })).toBeVisible();
    await expect(page.getByRole('tab', { name: /Tiny Robots/ }).getByText(/\d+%/)).toBeVisible();
    await page.getByRole('tab', { name: /Tiny Robots/ }).click();
    await expect(page.getByText('Finished and waiting for you.')).toBeVisible({ timeout: 300_000 });
    expect(google.state.uploads).toHaveLength(2);
    const [id] = readdirSync(join(home, 'channels'));
    expect(readFileSync(join(home, 'channels', id, 'hermes', 'SOUL.md'), 'utf8')).toContain('Little robots');
    expect(readFileSync(join(home, 'hermes', 'SOUL.md'), 'utf8')).not.toContain('Little robots');

    // Removed and connected again, it comes back as it was.
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('button', { name: 'Remove', exact: true }).click();
    await page.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(page.getByRole('tab', { name: /Tiny Robots/ })).toBeHidden();
    expect(google.state.revokes).toBe(0);
    await page.getByRole('button', { name: 'Add a channel' }).click();
    await page.getByRole('button', { name: 'Continue with Google' }).click();
    await expect(page.getByText('Finished and waiting for you.')).toBeVisible({ timeout: 20_000 });
    await main().click();
    await expect(page.getByRole('heading', { name: /The next video is ready/ })).toBeVisible();
  });

  await test.step('settings, dark mode and hardware acceleration', async () => {
    await page.getByRole('button', { name: 'Settings' }).click();
    await expect(page.getByText(/Rendering: .+\. Encoding: .+\./)).toBeVisible({ timeout: 60_000 });
    await page.getByRole('radio', { name: 'Dark' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await shot('settings');
    await page.getByRole('radio', { name: 'Ocean' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-accent', 'ocean');
    await page.getByRole('radio', { name: /Floating neon/ }).click();
    await expect(page.locator('.backdrop.neon').first()).toBeAttached();
    await shot('backgrounds');
    await page.getByRole('switch', { name: 'Hardware acceleration' }).click();
    await expect(page.getByText('Off. Everything runs on the processor.', { exact: false })).toBeVisible();
    await page.getByRole('switch', { name: 'Hardware acceleration' }).click();
    await page.keyboard.press('Escape');
    await shot('dashboard-dark');
    await page.getByRole('button', { name: 'Pause' }).click();
    await expect(page.getByRole('heading', { name: 'Paused' })).toBeVisible();
    if (existsSync(join(home, 'hydrogen.db'))) writeFileSync(join(home, 'done'), '');
  });
});
