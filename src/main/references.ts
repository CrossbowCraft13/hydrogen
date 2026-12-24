import { MAX_REFERENCES } from '../shared/types';
import type { Db } from './db';
import { channelsIn, type YouTube } from './youtube';

/** Adds the channels in a pasted text to those the owner wants this channel to feel like. Returns what could not be used. */
export async function addReferences(db: Db, youtube: Pick<YouTube, 'connected' | 'find'>, text: string): Promise<{ missed: string[] }> {
  const { found, unclear } = channelsIn(text);
  if (!found.length) throw new Error('Paste a link to a YouTube channel, or its @name.');
  if (!youtube.connected) throw new Error('Connect YouTube first, so Hydrogen can look the channel up.');
  const own = db.get<{ id: string }>('channel')?.id;
  const missed = [...unclear];
  for (const who of found) {
    const c = await youtube.find(who);
    if (!c) { missed.push(who.replace(/^(video|user):/, '')); continue; }
    if (c.id === own) throw new Error('That is this channel itself. Choose another one.');
    if (db.references().some((r) => r.id === c.id)) continue;
    if (db.references().length >= MAX_REFERENCES) throw new Error(`${MAX_REFERENCES} channels are the most. Remove one first.`);
    db.addReference(c);
  }
  return { missed };
}
