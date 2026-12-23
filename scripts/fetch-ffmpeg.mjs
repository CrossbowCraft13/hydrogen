// Puts the LGPL Windows build of FFmpeg in vendor/ffmpeg, where the installer picks it up.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const base = 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest';
const name = 'ffmpeg-n8.1-latest-win64-lgpl-shared-8.1';
const out = join(import.meta.dirname, '..', 'vendor', 'ffmpeg');
if (existsSync(join(out, 'ffmpeg.exe'))) { console.log('FFmpeg is already here.'); process.exit(0); }

const get = (file) => execFileSync('curl', ['-fsSL', '--retry', '3', `${base}/${file}`], { maxBuffer: 1 << 30 });
const want = get('checksums.sha256').toString().split('\n').find((l) => l.endsWith(`${name}.zip`))?.slice(0, 64);
const zip = get(`${name}.zip`);
const got = createHash('sha256').update(zip).digest('hex');
if (got !== want) throw new Error(`The FFmpeg download does not match its checksum. Expected ${want}, got ${got}.`);

const tmp = mkdtempSync(join(tmpdir(), 'ffmpeg-'));
writeFileSync(join(tmp, 'f.zip'), zip);
// Windows ships bsdtar, which reads zip files.
if (process.platform === 'win32') execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', 'f.zip'], { cwd: tmp });
else execFileSync('unzip', ['-q', 'f.zip'], { cwd: tmp });
mkdirSync(out, { recursive: true });
const bin = join(tmp, name, 'bin');
for (const f of readdirSync(bin)) if (f !== 'ffplay.exe') cpSync(join(bin, f), join(out, f));
cpSync(join(tmp, name, 'LICENSE.txt'), join(out, 'LICENSE.txt'));
writeFileSync(join(out, 'SOURCE.txt'), `FFmpeg, LGPL build ${name}\nsha256 ${got}\nBuild scripts: https://github.com/BtbN/FFmpeg-Builds\nSource code: https://github.com/FFmpeg/FFmpeg\n`);
rmSync(tmp, { recursive: true });
console.log(readFileSync(join(out, 'SOURCE.txt'), 'utf8'));
