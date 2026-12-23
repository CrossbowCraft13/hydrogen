import type { Metrics, Point } from '../../shared/types';
import type { Measures } from '../studio/media';

/** One thing that is known for sure about a video, with a short label that Hermes can point at. */
export interface Fact { label: string; text: string }

const one = (n: number, digits = 1) => Number(n.toFixed(digits)).toString();

/** Splits the description of the frames into numbered facts. F is what a frame shows, X is a flaw someone saw. */
export function frameFacts(words: string): Fact[] {
  const out: Fact[] = [];
  for (const line of words.split(/\r?\n/)) {
    const m = /^[\s*#>-]*([FX])\s?(\d{1,2})\b[\s*:.)-]*(.+)$/.exec(line);
    if (m) out.push({ label: `${m[1]}${Number(m[2])}`, text: `${m[1] === 'F' ? `Frame ${Number(m[2])}` : 'Seen in the frames'}: ${m[3].replace(/\*+/g, '').trim()}` });
  }
  return out;
}

export function measureFacts(m: Measures | null): Fact[] {
  if (!m) return [];
  return [
    `It runs ${one(m.seconds)} seconds.`,
    m.cuts > 0 ? `The picture changes completely ${m.cuts} times, about every ${one(m.seconds / (m.cuts + 1))} seconds.` : 'There is no hard cut in it.',
    `The picture stands still for ${one(m.frozen)} seconds in total.`,
    ...(m.loudness === null ? ['It has no sound.'] : [`The sound averages ${one(m.loudness)} dB, and ${one(m.silent)} seconds are silent.`]),
  ].map((text, i) => ({ label: `M${i + 1}`, text: `Measured: ${text}` }));
}

/** YouTube's own numbers, next to what the channel usually gets. */
export function numberFacts(m: Metrics | null, usual: Partial<Metrics>, retention: [number, number][] = []): Fact[] {
  if (!m) return [];
  const beside = (v: number | undefined, show: (n: number) => string) => (v === undefined ? '' : ` The channel's middle video of this kind has ${show(v)}.`);
  const lines = [
    `${m.views} views.${beside(usual.views, (n) => String(Math.round(n)))}`,
    m.averageViewPercentage !== undefined && `Viewers watched ${one(m.averageViewPercentage)}% of it on average.${beside(usual.averageViewPercentage, (n) => `${one(n)}%`)}`,
    m.clickRate !== undefined && `${one(m.clickRate)}% of the people who saw the title and picture clicked.${beside(usual.clickRate, (n) => `${one(n)}%`)}`,
    m.subscribersGained !== undefined && `${m.subscribersGained} new subscribers.`,
    `${m.likes} likes and ${m.comments} comments.`,
    m.revenue !== undefined && `It earned $${m.revenue.toFixed(2)}.`,
    ...drops(retention),
  ].filter(Boolean) as string[];
  return lines.map((text, i) => ({ label: `N${i + 1}`, text: `YouTube: ${text}` }));
}

/** The places where the most viewers left. */
function drops(r: [number, number][]): string[] {
  const steps = r.slice(1).map(([at, share], i) => ({ from: r[i][0], at, lost: r[i][1] - share })).filter((d) => d.lost > .04).sort((a, b) => b.lost - a.lost).slice(0, 2);
  return steps.map((d) => `${Math.round(d.lost * 100)} of 100 viewers left between ${Math.round(d.from * 100)}% and ${Math.round(d.at * 100)}% of it.`);
}

export const factList = (facts: Fact[]) => facts.map((f) => `${f.label}: ${f.text}`).join('\n');

/**
 * Keeps only what rests on something real. Hermes has to name the labels a remark comes from.
 * A remark without one, or with a label that does not exist, is thrown away instead of shown or passed on.
 */
export function proven(points: { text: string; proof: string[] }[], facts: Fact[]): Point[] {
  const known = new Map(facts.map((f) => [f.label, f.text]));
  return points.flatMap((p) => {
    const real = [...new Set(p.proof.map((l) => l.trim().toUpperCase()))].flatMap((l) => (known.has(l) ? [known.get(l)!] : []));
    return real.length ? [{ text: p.text.trim(), proof: real.slice(0, 2).join(' ') }] : [];
  });
}
