import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import type { Db } from './db';

interface Removed { id: string; youtubeId: string }

/** The first channel. Its files stay where version 1.0.0 put them, directly in Hydrogen's folder. */
export const FIRST = 'main';

/** Which channels and single videos exist and which one is on screen. The lists live in the first channel's database, next to the app's own settings. */
export class Registry {
  constructor(private readonly root: string, private readonly db: Db) {}

  /** The channels, and after them the single videos. */
  ids(): string[] { return [...this.channels(), ...this.singles()]; }

  private channels(): string[] { return this.db.get<string[]>('channels') ?? [FIRST]; }
  private singles(): string[] { return this.db.get<string[]>('singles') ?? []; }
  isSingle(id: string): boolean { return this.singles().includes(id); }

  active(): string {
    const ids = this.ids();
    const at = this.db.get<string>('activeChannel');
    return at && ids.includes(at) ? at : ids[0];
  }

  select(id: string) { if (this.ids().includes(id)) this.db.set('activeChannel', id); }

  dir(id: string): string { return id === FIRST ? this.root : join(this.root, this.isSingle(id) ? 'singles' : 'channels', id); }

  add(kind: 'channels' | 'singles' = 'channels'): string {
    const id = randomBytes(6).toString('hex');
    this.db.set(kind, [...(kind === 'channels' ? this.channels() : this.singles()), id]);
    this.db.set('activeChannel', id);
    return id;
  }

  /** Takes a channel off the list. Its folder is kept, so connecting the same YouTube channel later brings it back. */
  remove(id: string, youtubeId: string | null) {
    const ids = this.channels();
    if (!ids.includes(id)) return;
    if (ids.length === 1) throw new Error('Hydrogen needs at least one channel.');
    const at = this.active();
    const rest = ids.filter((x) => x !== id);
    this.db.set('channels', rest);
    if (at === id) this.db.set('activeChannel', rest[Math.max(0, ids.indexOf(id) - 1)]);
    if (youtubeId) this.db.set('removedChannels', [...this.removed().filter((r) => r.youtubeId !== youtubeId), { id, youtubeId }]);
  }

  /** Takes a single video off the list. Its folder is deleted, now or when Hydrogen starts next. */
  removeSingle(id: string) {
    if (!this.isSingle(id)) return;
    const at = this.active();
    const dir = this.dir(id);
    const ids = this.ids();
    this.db.set('singles', this.singles().filter((x) => x !== id));
    if (at === id) this.db.set('activeChannel', ids[Math.max(0, ids.indexOf(id) - 1)]);
    this.db.set('leftovers', [...this.leftovers(), dir]);
  }

  /** Folders of removed single videos that are still there. */
  leftovers(): string[] { return this.db.get<string[]>('leftovers') ?? []; }
  cleared(dir: string) { this.db.set('leftovers', this.leftovers().filter((d) => d !== dir)); }

  private removed(): Removed[] { return this.db.get<Removed[]>('removedChannels') ?? []; }

  /** The earlier folder of a YouTube channel that was removed, if there is one. */
  earlier(youtubeId: string): string | null { return this.removed().find((r) => r.youtubeId === youtubeId)?.id ?? null; }

  /** Puts a removed channel back in the place of a new, still empty one. */
  bringBack(id: string, insteadOf: string) {
    this.db.set('channels', this.channels().map((x) => (x === insteadOf ? id : x)));
    this.db.set('activeChannel', id);
    this.db.set('removedChannels', this.removed().filter((r) => r.id !== id));
  }
}
