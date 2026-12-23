// Draws the app icon. Run again after changing the mark: node scripts/icon.mjs
import { chromium } from '@playwright/test';
import { writeFileSync } from 'node:fs';

const svg = (s) => `<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}" viewBox="0 0 100 100"><rect width="100" height="100" rx="23" fill="#12161d"/>
<g transform="translate(50 50) scale(.86) translate(-50 -50)"><circle cx="50" cy="50" r="15" fill="#7ba2ff"/><circle cx="50" cy="50" r="36" fill="none" stroke="#7ba2ff" stroke-width="${s < 40 ? 6 : 3.5}" opacity=".5"/>
<circle cx="75.5" cy="24.5" r="${s < 40 ? 11 : 8.5}" fill="#fff"/></g></svg>`;
const b = await chromium.launch({ channel: process.env.CI ? undefined : 'chrome' });
const page = await b.newPage();
const shot = async (s) => { await page.setViewportSize({ width: s, height: s }); await page.setContent(`<style>body{margin:0}svg{display:block}</style>${svg(s)}`); return page.screenshot({ omitBackground: true }); };
writeFileSync('resources/icon.png', await shot(512));
const sizes = [16, 24, 32, 48, 64, 128, 256];
const pngs = []; for (const s of sizes) pngs.push(await shot(s));
const head = Buffer.alloc(6 + 16 * sizes.length); head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
let at = head.length;
sizes.forEach((s, i) => { const o = 6 + 16 * i; head[o] = head[o + 1] = s % 256; head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6); head.writeUInt32LE(pngs[i].length, o + 8); head.writeUInt32LE(at, o + 12); at += pngs[i].length; });
writeFileSync('build/icon.ico', Buffer.concat([head, ...pngs]));
await b.close();
