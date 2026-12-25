import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

/** Integration tests use the real programs, and are skipped where one is not installed. */
export function find(name: string, ...extra: string[]): string | null {
  const exts = process.platform === 'win32' ? ['.exe'] : [''];
  const dirs = [...extra, ...(process.env.PATH ?? '').split(delimiter), join(homedir(), '.local', 'bin')];
  for (const d of dirs) for (const e of exts) { const p = join(d, name + e); if (d && existsSync(p)) return p; }
  return null;
}
const local = process.env.LOCALAPPDATA ?? '';
const craftDirs = (process.env.HYDROGEN_CRAFT_DIR ?? '').split(delimiter);
export const real = {
  claude: find('claude'),
  hermes: find('hermes', join(local, 'hermes', 'bin'), join(local, 'hermes', 'hermes-agent', 'venv', 'Scripts')),
  blender: process.env.HYDROGEN_BLENDER ?? find('blender'),
  ytdlp: process.env.HYDROGEN_YTDLP ?? find('yt-dlp'),
  ffmpeg: find('ffmpeg', join(process.cwd(), 'vendor', 'ffmpeg')),
  ffprobe: find('ffprobe', join(process.cwd(), 'vendor', 'ffmpeg')),
  filmcraft: find('filmcraft-cli', ...craftDirs),
  effectcraft: find('effectcraft-cli', ...craftDirs),
};
