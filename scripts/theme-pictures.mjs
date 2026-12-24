// Draws every theme's background once, as pictures for the theme picker and for computers that do not move it.
// Run it after a change to src/renderer/src/themes: node scripts/theme-pictures.mjs [theme]
import { chromium } from '@playwright/test';
import { build } from 'esbuild';
import { writeFileSync } from 'node:fs';

const DIR = 'src/renderer/src/themes';
const { outputFiles } = await build({
  stdin: { contents: `export { THEMES } from './themes'; export { prepare, START } from './scenes';`, resolveDir: DIR }, bundle: true, write: false, format: 'iife', globalName: 'themes', define: { 'import.meta.glob': 'Object' },
});
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage();
await page.addScriptTag({ content: outputFiles[0].text });
for (const skin of await page.evaluate(() => themes.THEMES.map((t) => t.value))) {
  if (process.argv[2] && process.argv[2] !== skin) continue;
  for (const mode of ['light', 'dark']) {
    const made = await page.evaluate(([skin, mode]) => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 1920, height: 1200 });
      const scene = themes.prepare(canvas, skin, themes.THEMES.find((t) => t.value === skin)[mode], mode === 'dark', true);
      scene.draw(themes.START);
      const small = Object.assign(document.createElement('canvas'), { width: 400, height: 250 });
      const g = small.getContext('2d');
      g.imageSmoothingQuality = 'high';
      g.drawImage(canvas, 0, 0, 400, 250);
      const out = [canvas.toDataURL('image/webp', .86), small.toDataURL('image/webp', .86)];
      scene.end();
      return out;
    }, [skin, mode]);
    for (const [i, end] of ['', '-small'].entries()) writeFileSync(`${DIR}/${skin}-${mode}${end}.webp`, Buffer.from(made[i].split(',')[1], 'base64'));
  }
  console.log(skin);
}
await browser.close();
