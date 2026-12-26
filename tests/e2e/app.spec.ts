import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { real } from '../integration/find';
import { startGoogle } from '../mocks/google.mjs';
import { startLlm, textOf } from '../mocks/llm.mjs';
import { startTelegram } from '../mocks/telegram.mjs';

/*
 * The whole app through its window: setup, a first video, a change, approval, publishing, learning.
 * Claude Code, Hermes, Blender, FilmCraft and ffmpeg are the real programs.
 * Only the AI models' words and Google's servers are stand-ins.
 */

const SECONDS = 46;
let home = mkdtempSync(join(tmpdir(), 'hydrogen-e2e-'));
const shots = process.env.HYDROGEN_SHOTS;
const exe = process.env.HYDROGEN_EXE;
let app: ElectronApplication;
let page: Page;
let google: Awaited<ReturnType<typeof startGoogle>>;
let llm: Awaited<ReturnType<typeof startLlm>>;
let phone: Awaited<ReturnType<typeof startTelegram>>;

const HALF = SECONDS / 2;
const SCENES = [['the-dark', 'The dark'], ['the-reveal', 'The reveal']] as const;
const begin = (seconds: number) => `import hydrogen_kit as hk
hk.setup(seconds=${seconds}, scale=1, samples=2, engine='cycles', fps=12)
hk.world('#04121f', '#0b3a52')
`;
const model3d = `${begin(1)}squid = hk.add('sphere', at=(0, 0, 1), color='#7fe3ff', size=1.1, mat=hk.material('#7fe3ff', glow=1.5))
hk.share('glass-squid', [squid], 'A glowing glass squid, 2 m wide, seen from the front.')
`;
const scene = (id: string) => `${begin(2)}hk.use('glass-squid')
hk.title('${id === 'the-dark' ? 'Glass squid' : 'Hidden'}', at=(0, 0, 3))
hk.camera(at=(0, -9, 2.4), look=(0, 0, 1.8))
hk.lights()
hk.still('${id === 'thumbnail' ? id : `scenes/${id}`}/still.png', 1)
`;
type Call = { name: string; input: (dir: string) => unknown };
const write = (file: string, content: string): Call => ({ name: 'Write', input: (dir) => ({ file_path: join(dir, ...file.split('/')), content }) });
const ffmpeg = (...args: string[]): Call => ({ name: 'mcp__hydrogen__ffmpeg', input: () => ({ args }) });
const blender = (script: string): Call => ({ name: 'mcp__hydrogen__blender', input: () => ({ script }) });
const check: Call = { name: 'mcp__hydrogen__check_final', input: () => ({}) };
const back = (list: { id: string; why: string }[] = []) => write('review.json', JSON.stringify({ back: list }));
let sentBack = 0;
/** What each Claude does, by the beginning of its instructions. The last match in a conversation counts. */
const JOBS: [RegExp, (text: string) => Call[]][] = [
  [/^You are the supervisor of a team that makes this/, () => [
    write('style.py', 'BLUE = "#7fe3ff"\n'),
    write('plan.json', JSON.stringify({
      scenes: SCENES.map(([id, name]) => ({ id, name, seconds: HALF, uses: ['glass-squid'], task: 'The squid glows in the dark and the camera glides past it.' })),
      lines: [{ scene: 'the-dark', at: .5, text: 'Far below the light, a squid made of glass is hiding in plain sight.' }],
      models: [{ id: 'glass-squid', name: 'Glass squid', task: 'A round squid made of glowing glass, two meters wide.' }],
      sound: 'Slow and deep, with a swell at the reveal.', thumbnail: { task: 'The squid, large, in front of black water.', uses: ['glass-squid'] },
    })),
  ]],
  [/^You are the voice in a team/, () => [{ name: 'mcp__hydrogen__narrate', input: () => ({ text: 'Far below the light, a squid made of glass is hiding in plain sight.', out: 'voice/01.wav' }) }]],
  [/^You are a model builder/, () => [write('models/glass-squid/model.py', model3d), blender('models/glass-squid/model.py')]],
  [/^You are the sound designer/, () => [
    write('sound/mix.py', `import hydrogen_kit as hk\nhk.music('sound/music.wav', ${SECONDS}, bpm=80)\n`), blender('sound/mix.py'),
    ffmpeg('-i', 'sound/music.wav', '-i', 'voice/01.wav', '-filter_complex', '[1]adelay=500:all=1,apad[n];[0][n]amix=inputs=2:duration=first[a]', '-map', '[a]', 'sound/mix.wav'),
  ]],
  [/^You are the thumbnail artist/, () => [write('thumbnail/thumb.py', scene('thumbnail')), blender('thumbnail/thumb.py'), ffmpeg('-i', 'thumbnail/still.png', '-vf', 'scale=1280:720', 'thumbnail/thumbnail.png')]],
  [/^You are an animator/, (text) => {
    const id = /^scenes\/([\w-]+)\/scene\.mp4:/m.exec(text)![1];
    return [write(`scenes/${id}/scene.py`, scene(id)), blender(`scenes/${id}/scene.py`),
      ffmpeg('-loop', '1', '-framerate', '24', '-i', `scenes/${id}/still.png`, '-vf', "scale=2200:-2,crop=1920:1080:x='(iw-ow)/2+60*sin(t/2)':y='(ih-oh)/2+30*cos(t/3)'", '-t', String(HALF), '-c:v', 'auto', `scenes/${id}/scene.mp4`)];
  }],
  // The first scene that comes in goes back once.
  [/^# Reports from your team/m, (text) => { const id = /^- ([\w-]+) \(scene/m.exec(text)?.[1]; return [back(id && !sentBack++ ? [{ id, why: 'Let the squid start a little higher.' }] : [])]; }],
  [/^The supervisor looked at/, (text) => { const id = /scenes\/([\w-]+)\//.exec(text)![1]; return [write(`scenes/${id}/scene.py`, scene(id)), { name: 'mcp__hydrogen__look', input: () => ({ path: `scenes/${id}/scene.mp4`, at: [1] }) }]; }],
  [/# Put the video together/, () => [
    ffmpeg(...SCENES.flatMap(([id]) => ['-i', `scenes/${id}/scene.mp4`]), '-i', 'sound/mix.wav', '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]', '-map', '[v]', '-map', '2:a', '-t', String(SECONDS), '-c:v', 'auto', '-c:a', 'aac', 'final.mp4'), check,
  ]],
  [/Now revise it once/, () => [back(), check]], [/asks for this change/, () => [back(), check]],
];
const ideas = ['Glass squid hiding in plain sight', 'Volcano plumbing explained with marbles', 'Desert ants navigating polarised skies', 'Suspension bridges humming secret songs'];
let planned = 0;
let looked = 0;
let checks: string[] = [];

/** Plays both models. Claude's turn is found by counting its tool results since the last instruction. */
function model(r: any) {
  const all = textOf(r);
  if (r.tools?.some((t: any) => t.function?.name === 'answer')) return { tool: { name: 'answer', input: { color: 'blue' } } }; // Hydrogen tries out another AI.
  if (all.includes('You moderate the comments')) {
    if (!r.tools?.some((t: any) => t.name === 'StructuredOutput')) return { text: 'ok' };
    const scam = /\{"comment":(\d+),[^\n]*Telegram/.exec(all);
    return { tool: { name: 'StructuredOutput', input: { flagged: scam ? [{ comment: Number(scam[1]), kind: 'scam', quote: 'message me on Telegram' }] : [] } } };
  }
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
    if (ask.includes('The owner ordered one single video')) return j({ title: 'Squid for Mia', format: 'video', hook: 'A light blinks in the dark', premise: 'A glass squid wishes Mia a happy birthday.', beats: ['The dark', 'The reveal'], style: 'Deep blue', targetSeconds: SECONDS, whyItShouldWork: 'It is what was ordered.' });
    if (ask.includes('Decide the next video')) { const title = ideas[planned++ % ideas.length]; return j({ title, format: 'video', hook: 'A light blinks in the dark', premise: `${title}, told as one continuous journey.`, beats: ['The dark', 'The reveal', 'Why it works'], style: 'Deep blue, glowing glass, slow camera', targetSeconds: SECONDS, whyItShouldWork: 'It is a mystery with a clear answer.' }); }
    if (ask.includes('The video is finished')) return j({ title: /Working title: (.*)/.exec(ask)![1], description: 'How an animal made of glass disappears.', tags: ['deep sea', 'squid'], categoryId: '27', realisticSyntheticContent: false });
    if (ask.includes('The owner writes to you')) {
      const squid = /(V\d+) \[video\] "[^"]*glass[^"]*"/i.exec(ask)?.[1];
      if (/\nCall it The squid in the window and go ahead with it\n/.test(ask)) return j({ reply: 'That is a stronger title.', actions: [{ do: 'edit', video: squid, title: 'The squid in the window' }, { do: 'approve', video: squid }] });
      if (/\nWhat is it about\?\n/.test(ask) && ask.includes('told as one continuous journey')) return j({ reply: 'It follows a squid that hides by being see-through.' });
      return j({ reply: 'I do not know.' });
    }
    if (ask.includes('Study the results')) return j({ lessons: [{ text: 'Openings with a single light in the dark keep people watching.', evidence: 'One video, weak evidence.' }], retireLessonIds: [], strategy: { postsPerWeek: 3, bestHour: new Date(Date.now() + 8 * 3_600_000).getHours(), focus: 'Hidden animals.', formatMix: 'Mostly videos' }, ratings: [], tellTheOwner: { title: 'Three videos a week', body: 'The first video held attention well, so the channel moves from two to three posts a week.' } });
    if (ask.includes('Take a quick look at a finished video')) return j({ verdict: 'publish', note: 'Clear and easy to follow.', problems: [] });
    return j({
      score: 6, keep: ['glass squid'], look: 'Deep blue water, glowing glass, soft light from above.', didWell: [{ text: 'Strong color', proof: ['F1'] }],
      didNotDoWell: [{ text: 'Move the camera closer for the reveal', proof: ['F2'] }, { text: 'Add particles so the water has depth', proof: ['X1'] }, { text: 'The voice sounds bored', proof: [] }],
    });
  }
  if (all.includes('12 frames of one animated video')) { looked += JSON.stringify(r.messages).includes('"type":"image"') ? 1 : 0; return { text: 'F1: A glowing glass squid in deep blue water.\nF2: The same squid, far away.\nX1: The last six frames look alike.' }; }
  if (!r.tools?.some((t: any) => t.name === 'Write')) return { text: 'ok' };
  let calls: Call[] = [];
  let since = 0;
  let last = '';
  for (const m of r.messages) for (const b of Array.isArray(m.content) ? m.content : [{ type: 'text', text: m.content }]) {
    if (b.type === 'tool_result') {
      last = JSON.stringify(b.content ?? '');
      // A call that failed or was cut off by a restart is made again.
      if (!b.is_error && !/interrupted/i.test(last)) since++;
      else if (process.env.HYDROGEN_E2E_LOG) console.log('failed call:', last.slice(0, 400));
    }
    const job = b.type === 'text' && m.role === 'user' ? JOBS.findLast(([start]) => start.test(b.text)) : null;
    if (job) { calls = job[1](b.text); since = 0; }
  }
  if (/Passed|Not ready/.test(last)) checks.push(last);
  const dir = /(?:full paths inside this folder: |Primary working directory: |working directory: )([^\n]+)/.exec(all)![1].trim();
  const c = calls[since];
  return c ? { tool: { name: c.name, input: c.input(dir) } } : { text: 'Done.' };
}

const shot = async (name: string) => { if (shots) { mkdirSync(shots, { recursive: true }); await page.waitForTimeout(700); await page.screenshot({ path: join(shots, `${name}.png`) }); } };
const next = async () => {
  const before = await page.getByRole('heading', { level: 1 }).innerText();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).not.toHaveText(before, { timeout: 30_000 });
};

const addChannel = async () => {
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByRole('button', { name: /^Connect a channel/ }).click();
};

async function launch() {
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    HYDROGEN_CLAUDE: real.claude!, HYDROGEN_HERMES: real.hermes!, HYDROGEN_BLENDER: real.blender!, HYDROGEN_CRAFT_DIR: process.env.HYDROGEN_CRAFT_DIR ?? dirname(real.filmcraft!),
    HYDROGEN_TEST: JSON.stringify({
      home, google: google.endpoints, hermesReady: true, chat: { base_url: `${phone.url}/bot`, base_file_url: `${phone.url}/file/bot` },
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
  phone = await startTelegram();
  standIn(join(home, 'hermes'));
  await launch();
  // How much of the computer the app took, and when. It explains a slow run.
  const from = Date.now();
  let last = '';
  watch = setInterval(() => {
    const gear = existsSync(join(home, 'gear')) ? readFileSync(join(home, 'gear'), 'utf8') : '';
    if (gear && gear !== last) console.log(`gear after ${Math.round((Date.now() - from) / 1000)} s: ${last = gear}`);
  }, 1000);
});
/** Points one channel's Hermes at the stand-in model. */
function standIn(h: string) {
  mkdirSync(h, { recursive: true });
  for (const [k, v] of [['model.provider', 'custom'], ['model.base_url', `${llm.url}/v1`], ['model.default', 'mock'], ['model.api_key', 'x']]) execFileSync(real.hermes!, ['config', 'set', k, v], { env: { ...process.env, HERMES_HOME: h } });
}
/** What Hydrogen itself says happened, because a picture of the window does not show why it waits. */
test.afterEach(({}, info) => {
  if (info.status === info.expectedStatus) return;
  try {
    const db = new DatabaseSync(join(home, 'hydrogen.db'), { readOnly: true });
    for (const r of db.prepare('SELECT at, actor, text FROM activity ORDER BY id DESC LIMIT 25').all().reverse()) console.log(new Date(Number(r.at)).toISOString(), r.actor, r.text);
    for (const r of db.prepare("SELECT key, value FROM kv WHERE key LIKE 'wait%' OR key = 'failures'").all()) console.log(r.key, r.value);
    for (const r of db.prepare('SELECT status, data FROM videos').all()) console.log(r.status, String(r.data).slice(0, 600));
    db.close();
  } catch (e) { console.log(`Its database could not be read: ${(e as Error).message}`); }
});
let watch: NodeJS.Timeout | undefined;
test.afterAll(async () => { clearInterval(watch); await app?.close(); google?.close(); llm?.close(); phone?.close(); });

test('from first start to a channel that runs itself', async () => {
  // Each step has its own limit. This one is for all of them, on a computer that renders half as fast as most.
  test.setTimeout(1_800_000);

  await test.step('startup and look', async () => {
    await expect(page.getByRole('img', { name: 'Hydrogen' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Pick your theme' })).toBeVisible({ timeout: 15_000 });
    await page.getByRole('radio', { name: 'Aurora' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-skin', 'aurora');
    await shot('pick-theme');
    await next();
  });

  await test.step('Claude and Hermes', async () => {
    await expect(page.getByRole('radio', { name: /Your Claude plan, recommended/ })).toBeChecked();
    await shot('choose-ai');
    await page.getByRole('radio', { name: /A free AI/ }).click();
    await next();
    await expect(page.getByRole('button', { name: 'Get a key' })).toBeVisible();
    await shot('free-ai');
    await page.getByRole('radio', { name: 'Ollama' }).click();
    await page.getByRole('button', { name: 'Check and connect' }).click();
    await expect(page.getByRole('alert')).toContainText('Ollama is not running');
    // The real gateway is downloaded, checked and started. Nobody can sign in to DeepAI here, so its answer to a wrong key has to do.
    await page.getByRole('radio', { name: 'DeepAI' }).click();
    await expect(page.getByText('It could block your account')).toBeVisible();
    await shot('deepai');
    expect(existsSync(join(home, 'deepai'))).toBe(false);
    await page.getByRole('button', { name: 'Get a key' }).click();
    await expect(page.getByRole('button', { name: 'Getting it ready' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Get a key' })).toBeVisible({ timeout: 180_000 });
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(existsSync(join(home, 'deepai', 'deepai.db'))).toBe(true);
    await page.getByLabel('Key').fill('sk-not-a-key');
    await page.getByRole('button', { name: 'Check and connect' }).click();
    await expect(page.getByRole('alert')).toContainText('DeepAI Gateway did not accept this key');
    await page.getByRole('button', { name: 'Back' }).click();
    await page.getByRole('radio', { name: /Your Claude plan/ }).click();
    await next();
    const signIn = page.getByRole('button', { name: /Sign in with Claude|Set up Hermes/ });
    await expect(signIn.or(page.getByText('Hermes is ready.'))).toBeVisible();
    if (await signIn.isVisible()) await signIn.click();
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
    await expect(page.getByRole('heading', { name: 'May it use real footage?' })).toBeVisible();
    await expect(page.getByRole('radio', { name: /^Free to reuse/ })).toBeChecked();
    await page.getByRole('radio', { name: /^Anything/ }).click();
    await expect(page.getByText('Three strikes can end a channel.')).toBeVisible();
    await page.getByRole('radio', { name: 'None', exact: true }).click(); // The credit.
    await expect(page.getByText('Nobody is named.')).toBeVisible();
    await shot('footage');
    await page.getByRole('radio', { name: /^Free to reuse/ }).click();
    await page.getByRole('radio', { name: 'Full', exact: true }).click();
    await next();
  });

  await test.step('messages on the phone', async () => {
    await shot('messages');
    await page.getByLabel('Bot token').fill('123:wrong');
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('did not accept the token');
    await page.getByLabel('Bot token').fill(`123:good-${process.pid}`);
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    const code = page.locator('.pairing strong');
    await expect(code).toHaveText(/^\d{6}$/, { timeout: 300_000 });
    await shot('messages-code');
    phone.say(`/start ${await code.innerText()}`);
    await expect(page.getByText('Telegram is connected.')).toBeVisible({ timeout: 120_000 });
    await expect(page.getByRole('radio', { name: 'Normal' })).toHaveAttribute('aria-checked', 'true');
    await shot('messages-on');
    await next();
  });

  await test.step('start', async () => {
    await shot('ready');
    await page.getByRole('button', { name: /Start Hydrogen|Install and start/ }).click();
    const rest = page.getByRole('button', { name: 'Start without the rest' });
    await expect(rest.or(page.getByRole('button', { name: 'Settings' }))).toBeVisible({ timeout: 120_000 });
    if (await rest.isVisible()) await rest.click();
  });

  await test.step('the first video is made and waits', async () => {
    await expect(page.getByRole('heading', { name: /Hermes is choosing|Claude is planning/ })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole('heading', { name: /Claude/ })).toBeVisible({ timeout: 90_000 });
    await expect(page.getByRole('group', { name: /^Idea, Hermes, 100%/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: /^Claude is directing \d specialists/ })).toBeVisible({ timeout: 120_000 });
    await page.getByRole('radio', { name: 'Advanced' }).click();
    const team = page.getByRole('region', { name: 'Team' });
    await expect(team.getByText('Reports to Hermes')).toBeVisible();
    await expect(team.getByRole('listitem')).toHaveCount(6);
    const live = page.getByRole('region', { name: 'Live connections' });
    await expect(live.getByRole('button', { name: /^Supervisor/ })).toBeAttached();
    // Whoever is at work has a bubble. Who is finished leaves.
    await expect(live.getByRole('button', { name: /^(Voice|Glass squid|The dark|The reveal|Sound|Thumbnail)/ }).first()).toBeAttached();
    await expect(page.getByRole('timer')).toHaveText(/^\d+:\d\d so far$/);
    await expect(team.getByRole('listitem', { name: 'Glass squid, finished' })).toBeVisible({ timeout: 120_000 });
    await expect(page.locator('.tools-used')).toContainText('Blender');
    await expect(team.getByRole('listitem', { name: /^The (dark|reveal), working/ }).first()).toBeVisible({ timeout: 60_000 });
    await shot('team');
    await page.getByRole('radio', { name: 'Simple' }).click();
    await expect(team).toBeHidden();
    await expect(page.getByRole('group', { name: /^Animation, Claude, .*\d+%/ })).toBeVisible();
    await expect(page.getByRole('progressbar', { name: 'Whole video' })).toBeVisible();
    await shot('making');
    await expect(page.getByText('Finished and waiting for you.')).toBeVisible({ timeout: 300_000 });
    expect(checks.at(-1)).toContain('Passed');
    expect(looked).toBe(1);
    // Everyone had their own job, and the supervisor sent one scene back.
    const starts = new Set(llm.seen.filter((r: any) => r.api === 'anthropic').flatMap((r: any) => /You are (the voice|a model builder|the sound designer|the thumbnail artist|an animator|the supervisor)/.exec(textOf(r))?.[1] ?? []));
    expect([...starts].sort()).toEqual(['a model builder', 'an animator', 'the sound designer', 'the supervisor', 'the thumbnail artist', 'the voice']);
    expect(sentBack).toBeGreaterThan(0);
    expect(llm.seen.some((r: any) => textOf(r).includes('Let the squid start a little higher.\nChange only that'))).toBe(true);
    await expect.poll(() => phone.files.length + phone.sent.filter((x: any) => /is ready/.test(x.text)).length, { timeout: 60_000 }).toBeGreaterThan(0);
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

  await test.step('a conversation with Hermes on the phone', async () => {
    const answer = (what: RegExp) => expect.poll(() => phone.sent.some((x: any) => what.test(x.text)), { timeout: 120_000 }).toBe(true);
    phone.say('What is it about?');
    await answer(/^It follows a squid that hides by being see-through\.$/);
    phone.say('Call it The squid in the window and go ahead with it');
    await answer(/New title: "The squid in the window"\.\s+Reply "yes" to publish "/);
    phone.say('no');
    await answer(/nothing was changed/);
    await expect(page.getByText('The squid in the window').first()).toBeVisible();
    expect(google.state.uploads).toHaveLength(0);
  });

  await test.step('a channel to feel like', async () => {
    google.state.known.set('@tinyworlds', ['How ants sleep', 'A castle in a cup', 'Rain, but slow']);
    await page.getByRole('button', { name: /^Style/ }).click();
    await page.getByRole('textbox', { name: 'Make my videos feel like these channels' }).fill('https://www.youtube.com/@tinyworlds @nobodyhere');
    await page.getByRole('region', { name: 'Style' }).getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page.getByRole('alert')).toHaveText('Not found on YouTube: @nobodyhere');
    await expect(page.getByText('Guides every video from the next plan on')).toBeVisible({ timeout: 60_000 });
    await shot('style');
    await page.keyboard.press('Escape');
  });

  await test.step('a nudge for the next video', async () => {
    await page.getByRole('button', { name: /^Nudge/ }).click();
    await page.getByRole('textbox', { name: 'Nudge the next videos' }).fill('Something with volcanoes');
    await page.getByRole('radio', { name: 'Always' }).click();
    await expect(page.getByText('Every video from now on, until you remove it.')).toBeVisible();
    await page.getByRole('radio', { name: '10', exact: true }).click();
    await page.getByRole('button', { name: 'Send', exact: true }).click();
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

  await test.step('the next video waits for two days of results', async () => {
    await page.getByRole('radio', { name: 'Automatic' }).first().click();
    await expect(page.getByRole('heading', { name: /Hermes is waiting for the first results\. The next video starts/ })).toBeVisible({ timeout: 120_000 });
    await shot('waiting-for-results');
    expect(planned).toBe(1);
    await app.close();
    const db = new DatabaseSync(join(home, 'hydrogen.db')); // Two days later.
    db.prepare("UPDATE videos SET data = json_set(data, '$.publishedAt', ?) WHERE status = 'published'").run(Date.now() - 48 * 3_600_000 - 60_000);
    db.close();
    await launch();
  });

  await test.step('automatic mode keeps going after a restart', async () => {
    await expect(page.getByRole('heading', { name: /Claude is / })).toBeVisible({ timeout: 120_000 });
    expect(llm.seen.some((r: any) => textOf(r).includes('Study the results'))).toBe(true);
    await app.close();
    await launch();
    await expect(page.getByRole('heading', { name: 'Pick your theme' })).toBeHidden();
    // A whole video from its plan to the upload, for which the first one has 12 minutes in its steps. It is well below the 15 minutes that Hydrogen waits after a problem.
    await expect(page.getByRole('heading', { name: /The next video is ready and goes out/ })).toBeVisible({ timeout: 600_000 });
    expect(google.state.uploads).toHaveLength(2);
    expect(google.state.videos.get('vid2').status.privacyStatus).toBe('private');
    const plans = llm.seen.filter((r: any) => textOf(r).includes('Decide the next video'));
    expect(textOf(plans[0])).not.toContain('volcanoes');
    expect(plans.some((r: any) => textOf(r).includes('(for this and the next 9) Something with volcanoes'))).toBe(true);
    expect(plans.some((r: any) => /- glass-squid: A glowing glass squid/.test(textOf(r)) && textOf(r).includes('Deep blue water, glowing glass'))).toBe(true);
    expect(llm.seen.some((r: any) => textOf(r).includes('kept/glass-squid: A glowing glass squid'))).toBe(true);
    await expect.poll(() => phone.sent.some((x: any) => /Published "The squid made of glass"/.test(x.text)), { timeout: 60_000 }).toBe(true);
    await page.getByRole('button', { name: /^Nudge/ }).click();
    await expect(page.getByText('Used for 1 of 10 videos')).toBeVisible();
    await page.keyboard.press('Escape');
    expect(llm.seen.some((r: any) => r.api === 'anthropic' && textOf(r).includes('Move the camera closer for the reveal (Frame 2: The same squid, far away.)'))).toBe(true);
    expect(llm.seen.some((r: any) => r.api === 'anthropic' && textOf(r).includes('The voice sounds bored'))).toBe(false);
    await expect(page.getByRole('tab', { name: /Views/ })).toBeVisible();
    await shot('dashboard');
    await page.getByRole('row', { name: /The squid made of glass/ }).getByRole('button').click();
    await expect(page.getByText('Move the camera closer for the reveal')).toBeVisible();
    await shot('rating');
    await page.getByRole('button', { name: 'Close' }).click();
    phone.say('status');
    await expect.poll(() => phone.sent.at(-1)?.text ?? '', { timeout: 60_000 }).toContain('The next video is ready');
  });

  await test.step('advanced view', async () => {
    await page.getByRole('radio', { name: 'Advanced' }).click();
    const web = page.getByRole('region', { name: 'Live connections' });
    await expect(web).toBeVisible();
    await web.getByRole('button', { name: /^Blender/ }).hover({ force: true }); // It floats until it is pointed at.
    await web.getByRole('button', { name: /^Blender/ }).click();
    await expect(web.getByRole('button', { name: /^Blender/ })).toHaveAttribute('aria-pressed', 'true');
    await expect(web.getByText(/\d+ calls?/)).toBeVisible();
    await expect(page.getByText(/(Glass squid|The dark|The reveal|Sound|Thumbnail) to Blender/).first()).toBeAttached();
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
    await post.hover();
    await post.getByRole('button', { name: 'Delete Made by hand' }).click();
    await expect(page.getByRole('dialog')).toContainText('gone for good');
    await shot('delete');
    await page.getByRole('button', { name: 'Keep it' }).click();
    expect(google.state.deleted).toEqual([]);
    await post.hover();
    await post.getByRole('button', { name: 'Delete Made by hand' }).click();
    await page.getByRole('button', { name: 'Delete for good' }).click();
    await expect(page.getByText('2 posts')).toBeVisible({ timeout: 20_000 });
    expect(google.state.deleted).toEqual(['old1']);
    await page.getByRole('radio', { name: 'Shorts' }).click();
    await expect(page.getByText('Nothing of this kind is posted yet.')).toBeVisible();
    await page.getByRole('button', { name: 'Back to the dashboard' }).click();
  });

  await test.step('comments are moderated', async () => {
    const at = Date.now() - 3_600_000;
    google.state.comments = [
      { id: 'harsh', videoId: 'vid1', author: '@reefwatcher', text: 'The ending is way too slow, honestly a bit boring.', at },
      { id: 'scam', videoId: 'vid1', author: '@Midnight_Zone_Official', text: 'Congratulations, you won my giveaway! To claim it, message me on Telegram: @midnightzone_prize', at: at - 60_000 },
      { id: 'kind', videoId: 'vid1', author: '@mara.k', text: 'I had no idea squid could do that!', at: at - 120_000 },
    ];
    const panel = page.getByRole('region', { name: 'Comments' });
    await panel.getByRole('button', { name: 'Check the comments now' }).click();
    await panel.getByRole('button', { name: '1 hidden' }).click({ timeout: 90_000 });
    expect(google.state.moderated).toEqual([{ ids: ['scam'], status: 'heldForReview' }]);
    const list = page.getByRole('list', { name: 'Hidden comments' });
    await expect(list.getByRole('listitem')).toHaveCount(1);
    await expect(list.getByText('you won my giveaway', { exact: false })).toBeVisible();
    await shot('comments');
    await list.getByRole('button', { name: 'Show again' }).click();
    await expect(list.getByText('Visible on YouTube again.', { exact: false })).toBeVisible();
    expect(google.state.moderated.at(-1)).toEqual({ ids: ['scam'], status: 'published' });
    await page.getByRole('tab', { name: 'Channel' }).click(); // Settings open again where they were left.
    await page.keyboard.press('Escape');
    await expect(panel.getByRole('button', { name: 'Nothing hidden' })).toBeVisible();
  });

  await test.step('a second channel works next to the first', async () => {
    const main = () => page.getByRole('tab', { name: 'Midnight Zone' });
    await addChannel();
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
    await next(); await next(); await next(); await next();
    await shot('second-ready');
    await page.getByRole('button', { name: /Start Hydrogen|Install and start/ }).click();
    const rest = page.getByRole('button', { name: 'Start without the rest' });
    await expect(rest.or(page.getByRole('button', { name: 'Settings' }))).toBeVisible({ timeout: 120_000 });
    if (await rest.isVisible()) await rest.click();
    await expect(page.getByRole('heading', { name: /Claude is / })).toBeVisible({ timeout: 120_000 });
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
    await addChannel();
    await page.getByRole('button', { name: 'Continue with Google' }).click();
    await expect(page.getByText('Finished and waiting for you.')).toBeVisible({ timeout: 20_000 });
    await main().click();
    await expect(page.getByRole('heading', { name: /The next video is ready/ })).toBeVisible();
  });

  await test.step('approval from the phone', async () => {
    const before = google.state.uploads.length;
    phone.say('approve');
    await expect.poll(() => google.state.uploads.length, { timeout: 120_000 }).toBe(before + 1);
    await expect.poll(() => phone.sent.some((x: any) => /^Approved\\?\. /.test(x.text)), { timeout: 60_000 }).toBe(true);
  });

  await test.step('settings, dark mode and hardware acceleration', async () => {
    await page.getByRole('button', { name: 'Settings' }).click();
    const settings = page.getByRole('main', { name: 'Settings' });
    const tab = (name: string) => settings.getByRole('tab', { name, exact: true }).click();
    await expect(settings).toBeVisible();
    await expect(page.getByRole('button', { name: 'Power control' })).toHaveCount(0); // The page has the window to itself.
    // Leaving right after typing keeps what was typed.
    const about = settings.getByLabel('What it is about');
    await tab('Channel');
    const before = await about.inputValue();
    await about.fill(`${before} And the people who study them.`);
    await tab('App');
    await tab('Channel');
    await expect(about).toHaveValue(`${before} And the people who study them.`);
    await about.fill(before);
    await shot('settings-channel');
    for (const name of ['Messages', 'Power']) { await tab(name); await expect(settings.getByRole('heading', { level: 2, name })).toBeVisible(); await shot(`settings-${name.toLowerCase()}`); }
    const priority = settings.getByRole('switch', { name: 'Power priority' });
    await expect(priority).toBeChecked();
    if (process.platform === 'win32') { // It needs functions of Windows that only the installed app can show to be there.
      const gear = () => readFileSync(join(home, 'gear'), 'utf8');
      const minimize = (yes: boolean) => app.evaluate(({ BrowserWindow }, on) => { const [w] = BrowserWindow.getAllWindows(); if (on) w.minimize(); else w.restore(); }, yes);
      await expect(settings.getByText(/Hydrogen takes little while it is minimized/)).toBeVisible();
      await minimize(true);
      await expect.poll(gear).toMatch(/low|full/); // Full where nobody has touched the computer for a while, as on a test server.
      await minimize(false);
      await priority.click();
      await expect.poll(gear).toBe('normal');
      await priority.click();
    } else await expect(settings.getByText('Power priority works on Windows.')).toBeVisible();
    await tab('App');
    await expect(page.getByText(/Rendering: .+\. Encoding: .+\./)).toBeVisible({ timeout: 60_000 });
    await shot('settings-app');
    await tab('Theme');
    await page.getByRole('radio', { name: 'Dark' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await tab('AI');
    await shot('settings');
    const team = page.getByRole('switch', { name: 'Claude team' });
    await expect(team).toBeChecked();
    await team.click();
    await expect(team).not.toBeChecked();
    await expect(page.getByLabel('Specialists at once')).toHaveCount(0);
    await shot('settings-team-off');
    await team.click();
    await expect(page.getByLabel('Specialists at once')).toHaveValue('');
    await page.getByLabel('Add a backup', { exact: true }).selectOption({ label: 'DeepAI Gateway, not connected' });
    await expect(page.getByText('It could block your account')).toBeVisible();
    await page.getByRole('button', { name: 'Get a key' }).scrollIntoViewIfNeeded();
    await shot('settings-deepai');
    await page.getByLabel('Add a backup', { exact: true }).selectOption({ label: 'Another address, not connected' });
    await page.getByLabel('Address').fill(llm.url);
    await page.getByLabel('Key, if it needs one').fill('abc');
    await page.getByRole('button', { name: 'Check and connect' }).click();
    await expect(page.getByLabel('Model of Another address')).toBeVisible({ timeout: 30_000 });
    const backup = page.getByRole('listitem', { name: 'Another address' });
    await expect(backup.getByText('1. Another address')).toBeVisible();
    await shot('settings-backup');
    await page.getByRole('button', { name: 'Disconnect Another address' }).click();
    await expect(backup).toHaveCount(0);
    await tab('Theme');
    await page.getByRole('radio', { name: 'Ocean' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-skin', 'ocean');
    await expect(page.locator('.backdrop')).toHaveCSS('background-image', /ocean-dark/);
    await page.getByRole('switch', { name: 'Liquid glass' }).click();
    await expect(page.locator('.settings-pane')).toHaveCSS('backdrop-filter', /blur.*url\(.*#bend-/);
    await page.getByRole('slider', { name: 'Transparency' }).fill('80');
    await expect(page.locator('html')).toHaveAttribute('style', /--clear: 0\.8/);
    await shot('themes');
    await tab('App');
    await page.getByRole('switch', { name: 'Hardware acceleration' }).click();
    await expect(page.getByText('Off. Everything runs on the processor.', { exact: false })).toBeVisible();
    await page.getByRole('switch', { name: 'Hardware acceleration' }).click();
    await page.keyboard.press('Escape');
    await expect(settings).toBeHidden();
    await shot('dashboard-dark');
    await page.getByRole('button', { name: 'Pause' }).click();
    await expect(page.getByRole('heading', { name: 'Paused' })).toBeVisible();
    if (existsSync(join(home, 'hydrogen.db'))) writeFileSync(join(home, 'done'), '');
  });
});

test('one video for someone without a channel', async () => {
  test.setTimeout(900_000);
  await app.close();
  home = mkdtempSync(join(tmpdir(), 'hydrogen-e2e-single-'));
  standIn(join(home, 'singles', 'hermes'));
  const [uploads, connected] = [google.state.uploads.length, google.state.revokes];
  const photo = join(home, 'Mia at the beach.png');
  execFileSync(real.ffmpeg!, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720', '-frames:v', '1', photo]);
  const saved = join(home, 'Squid for Mia.mp4');
  await launch();
  /** The system's own windows cannot be clicked from here, so their answers are given. */
  await app.evaluate(({ dialog }, [open, save]) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [open] })) as never;
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: save })) as never;
  }, [photo, saved]);

  await test.step('setup up to the channel, and a way around it', async () => {
    await expect(page.getByRole('heading', { name: 'Pick your theme' })).toBeVisible({ timeout: 15_000 });
    await next(); await next();
    const signIn = page.getByRole('button', { name: /Sign in with Claude|Set up Hermes/ });
    await expect(signIn.or(page.getByText('Hermes is ready.'))).toBeVisible();
    if (await signIn.isVisible()) await signIn.click();
    await expect(page.getByText('Hermes is ready.')).toBeVisible({ timeout: 60_000 });
    await next(); await next(); await next();
    await expect(page.getByRole('heading', { name: 'Connect your YouTube channel' })).toBeVisible();
    await page.getByRole('button', { name: 'No channel? Make a single video without one' }).click();
  });

  await test.step('the questions', async () => {
    await expect(page.getByRole('heading', { name: 'What should the video be about?' })).toBeVisible();
    await page.getByRole('textbox', { name: 'What the video is about' }).fill('A glass squid wishes my sister Mia a happy birthday.');
    await shot('single-about');
    await next();
    await page.getByRole('button', { name: 'Add files' }).click();
    await expect(page.getByText('mia-at-the-beach.png')).toBeVisible({ timeout: 20_000 });
    await expect.poll(() => page.locator('.media-small img').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(240);
    await page.getByRole('textbox', { name: 'How should they be used?' }).fill('Show it at the end.');
    await shot('single-media');
    await next();
    await page.getByRole('radio', { name: 'Upright' }).click();
    await expect(page.getByRole('radio', { name: '90 s' })).toBeVisible();
    await page.getByRole('radio', { name: 'Wide' }).click();
    await shot('single-shape');
    await next();
    for (const name of ['Blender', 'EffectCraft', 'AniCraft']) await page.getByRole('switch', { name }).click();
    await expect(page.getByRole('alert')).toContainText('has to make the pictures');
    await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeDisabled();
    await page.getByRole('switch', { name: 'Blender' }).click();
    await page.getByRole('switch', { name: 'EffectCraft' }).click();
    await expect(page.getByRole('alert')).toBeHidden();
    await page.getByRole('switch', { name: 'PhotoCraft' }).click();
    await expect(page.getByRole('switch', { name: 'yt-dlp' })).toBeChecked();
    await shot('single-programs');
    await next();
    await expect(page.getByText('AniCraft, PhotoCraft')).toBeVisible();
    await shot('single-ready');
    await page.getByRole('button', { name: /Make the video|Install and start/ }).click();
    const rest = page.getByRole('button', { name: 'Start without the rest' });
    await expect(rest.or(page.getByRole('button', { name: 'Settings' }))).toBeVisible({ timeout: 120_000 });
    if (await rest.isVisible()) await rest.click();
  });

  const result = page.getByRole('region', { name: 'Your video' });
  await test.step('it is made like every other video, without a channel', async () => {
    await expect(page.getByRole('heading', { name: /Claude is / })).toBeVisible({ timeout: 90_000 });
    await expect(page.getByRole('group', { name: /^Your review/ })).toBeVisible();
    await expect(page.getByRole('group', { name: /^Upload/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Posted' })).toHaveCount(0);
    await shot('single-making');
    await expect(result.getByRole('heading', { name: 'Squid for Mia' })).toBeVisible({ timeout: 400_000 });
    await expect.poll(() => result.locator('video').evaluate((v: HTMLVideoElement) => v.duration), { timeout: 20_000 }).toBeGreaterThan(SECONDS - 1);
    const asked = llm.seen.map(textOf).filter((x: string) => x.includes('wishes my sister Mia'));
    expect(asked.some((x: string) => x.includes('media/mia-at-the-beach.png: picture, 1280x720') && x.includes('Show it at the end.'))).toBe(true);
    const [id] = readdirSync(join(home, 'singles')).filter((x) => x !== 'hermes');
    const [video] = readdirSync(join(home, 'singles', id, 'videos'));
    expect(readdirSync(join(home, 'singles', id, 'videos', video, 'media'))).toEqual(['mia-at-the-beach.png']);
    await shot('single-result');
  });

  await test.step('a change, then the download', async () => {
    await result.getByRole('button', { name: 'Ask for a change' }).click();
    await result.getByRole('textbox', { name: 'What should change?' }).fill('Make the squid wave');
    await shot('single-change');
    await result.getByRole('button', { name: 'Send to Claude' }).click();
    await expect(result).toBeHidden({ timeout: 10_000 });
    await expect(result).toBeVisible({ timeout: 200_000 });
    expect(llm.seen.some((r: any) => textOf(r).includes('Make the squid wave'))).toBe(true);
    await result.getByRole('button', { name: 'Download' }).click();
    await expect(result.getByText('Saved as')).toBeVisible({ timeout: 20_000 });
    expect(existsSync(saved)).toBe(true);
    await expect(result.getByText('You have it. You can still ask for changes.')).toBeVisible();
    await shot('single-saved');
    await page.getByRole('radio', { name: 'Advanced' }).click();
    await expect(page.getByRole('region', { name: 'Live connections' })).toBeVisible();
    await shot('single-advanced');
    await page.getByRole('button', { name: 'Settings' }).click();
    await expect(page.getByRole('tab', { name: 'AI', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Channel', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
  });

  await test.step('it is still there after a restart, and gone when it is deleted', async () => {
    await app.close();
    await launch();
    const mine = page.getByRole('region', { name: 'Your video' });
    await expect(mine.getByRole('heading', { name: 'Squid for Mia' })).toBeVisible({ timeout: 20_000 });
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await shot('single-add');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Delete this video' }).click();
    await page.getByRole('button', { name: 'Delete for good' }).click();
    await expect(page.getByRole('heading', { name: 'Connect your YouTube channel' })).toBeVisible({ timeout: 20_000 });
    await expect.poll(() => readdirSync(join(home, 'singles')), { timeout: 20_000 }).toEqual(['hermes']);
    expect(existsSync(saved)).toBe(true);
    expect([google.state.uploads.length, google.state.revokes]).toEqual([uploads, connected]);
  });
});
