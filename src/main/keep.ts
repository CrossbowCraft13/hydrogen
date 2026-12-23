import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Kept } from '../shared/types';
import type { Db } from './db';

const MB = 1_000_000;
/** One thing may take this much, all of them together that much, and there are never more than this many. */
const LIMITS = { one: 300 * MB, all: 3000 * MB, count: 40 };

export const slug = (name: string) => name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

export interface Offer { id: string; name: string; about: string; files: string[]; bytes: number }

/** Reads a folder without following links, so nothing outside it can be pulled in. */
function measure(dir: string): { files: string[]; bytes: number } {
  const files: string[] = [];
  let bytes = 0;
  const walk = (at: string, prefix: string) => {
    for (const e of readdirSync(at, { withFileTypes: true })) {
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) walk(join(at, e.name), `${prefix}${e.name}/`);
      else if (!/\.blend\d+$/.test(e.name)) { files.push(prefix + e.name); bytes += lstatSync(join(at, e.name)).size; }
    }
  };
  walk(dir, '');
  return { files, bytes };
}

/** What Claude put in the video's `keep` folder. Each thing has its own folder with a line about it. */
export function offers(videoDir: string): Offer[] {
  const root = join(videoDir, 'keep');
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).flatMap((e) => {
    const dir = join(root, e.name);
    const about = join(dir, 'about.txt');
    const { files, bytes } = measure(dir);
    if (!slug(e.name) || files.every((f) => f === 'about.txt') || bytes > LIMITS.one) return [];
    return [{ id: slug(e.name), name: e.name.replace(/[-_]+/g, ' ').trim(), about: existsSync(about) ? readFileSync(about, 'utf8').trim().slice(0, 400) : '', files, bytes }];
  }).slice(0, 12);
}

/** A channel's own collection of characters, sets, props and music that Hermes found good enough to use again. */
export class KeptLibrary {
  constructor(private readonly dir: string, private readonly db: Db, private readonly now: () => number = Date.now) {}

  list(): Kept[] { return (this.db.get<Kept[]>('kept') ?? []).filter((k) => existsSync(join(this.dir, k.id))); }

  /** Takes things over from a finished video. The same name again replaces the older version. */
  take(videoDir: string, names: string[], videoId: string): Kept[] {
    const wanted = new Set(names.map(slug));
    const taken: Kept[] = [];
    let list = this.list();
    for (const o of offers(videoDir)) {
      if (!wanted.has(o.id)) continue;
      const source = readdirSync(join(videoDir, 'keep')).find((n) => slug(n) === o.id)!;
      const to = join(this.dir, o.id);
      rmSync(to, { recursive: true, force: true });
      mkdirSync(this.dir, { recursive: true });
      cpSync(join(videoDir, 'keep', source), to, { recursive: true, filter: (f) => !lstatSync(f).isSymbolicLink() && !/\.blend\d+$/.test(basename(f)) });
      const k: Kept = { id: o.id, name: o.name, about: o.about, files: o.files, bytes: o.bytes, from: videoId, at: this.now(), uses: list.find((x) => x.id === o.id)?.uses ?? 0 };
      list = [...list.filter((x) => x.id !== o.id), k];
      taken.push(k);
    }
    // When it gets too much, the things that were used least go first.
    const spare = () => [...list].filter((k) => !taken.includes(k)).sort((a, b) => a.uses - b.uses || a.at - b.at)[0];
    while (list.length > LIMITS.count || list.reduce((n, k) => n + k.bytes, 0) > LIMITS.all) { const out = spare(); if (!out) break; rmSync(join(this.dir, out.id), { recursive: true, force: true }); list = list.filter((k) => k !== out); }
    this.db.set('kept', list);
    return taken;
  }

  /** Copies everything into a new video's `kept` folder, so work on the video can never damage the originals. */
  give(videoDir: string): Kept[] {
    const list = this.list();
    for (const k of list) cpSync(join(this.dir, k.id), join(videoDir, 'kept', k.id), { recursive: true });
    return list;
  }

  /** Counts what a finished video really used, judged by its scripts. */
  used(videoDir: string) {
    const scripts: string[] = [];
    const walk = (dir: string) => { for (const e of readdirSync(dir, { withFileTypes: true })) { if (e.isDirectory()) { if (!['kept', 'keep', '.hydrogen'].includes(e.name)) walk(join(dir, e.name)); } else if (e.name.endsWith('.py') && e.name !== 'hydrogen_kit.py') scripts.push(readFileSync(join(dir, e.name), 'utf8')); } };
    try { walk(videoDir); } catch { return; }
    const all = scripts.join('\n');
    this.db.set('kept', this.list().map((k) => (all.includes(k.id) ? { ...k, uses: k.uses + 1 } : k)));
  }

  remove(id: string) {
    if (!this.list().some((k) => k.id === id)) return;
    rmSync(join(this.dir, id), { recursive: true, force: true });
    this.db.set('kept', this.list().filter((k) => k.id !== id));
  }
}
