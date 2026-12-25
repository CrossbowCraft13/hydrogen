import type { Settings } from './types';

// What Hermes writes about on its own. The settings, the window and the chat all read this list.

/** `little` is only what waits for the owner. Each amount includes the ones before it. */
export type Amount = 'little' | 'normal' | 'everything';
const AMOUNTS: Amount[] = ['little', 'normal', 'everything'];

export const NEWS = [
  { key: 'tellNeedsYou', group: 'Videos', from: 'little', title: 'Something needs your decision', note: 'Such as a finished video that waits for your yes.' },
  { key: 'tellPlanned', group: 'Videos', from: 'everything', title: 'The next video is chosen', note: 'Its title and what it is about.' },
  { key: 'tellUploaded', group: 'Videos', from: 'everything', title: 'A video is uploaded', note: 'With the time it goes public.' },
  { key: 'tellPosted', group: 'Videos', from: 'normal', title: 'A video is published', note: 'With the link.' },
  { key: 'tellResults', group: 'Videos', from: 'everything', title: 'Results are in', note: 'How a video did after two days, a week and a month.' },
  { key: 'tellSleep', group: 'Computer', from: 'normal', title: 'The computer is about to sleep', note: 'With the time it wakes. For when Hydrogen puts it to sleep.' },
  { key: 'tellWake', group: 'Computer', from: 'normal', title: 'The computer turned on or woke up', note: undefined },
  { key: 'tellProblems', group: 'Hydrogen', from: 'little', title: 'Something is wrong', note: 'Such as a lost sign-in.' },
  { key: 'tellLimit', group: 'Hydrogen', from: 'everything', title: 'A usage limit is reached', note: 'With the time the work goes on.' },
  { key: 'tellUpdates', group: 'Hydrogen', from: 'everything', title: 'Hydrogen was updated', note: undefined },
] as const satisfies readonly { key: keyof Settings; group: string; from: Amount; title: string; note: string | undefined }[];

export type NewsKey = (typeof NEWS)[number]['key'];

/** The switches for an amount. The daily summary has a time of its own and is not part of it. */
export const amountSettings = (a: Amount) => Object.fromEntries(NEWS.map((n) => [n.key, AMOUNTS.indexOf(n.from) <= AMOUNTS.indexOf(a)])) as Record<NewsKey, boolean>;
/** The amount that the switches match exactly, or null when the owner mixed their own. */
export const amountOf = (s: Settings): Amount | null => AMOUNTS.find((a) => Object.entries(amountSettings(a)).every(([k, v]) => s[k as NewsKey] === v)) ?? null;

export const hourName = (h: number) => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
