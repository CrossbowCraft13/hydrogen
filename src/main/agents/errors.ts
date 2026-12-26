/** The plan's usage limit was reached. Not a failure: work continues when it resets. */
export class LimitError extends Error {
  /** Whose limit it is. */
  route?: string;
  constructor(readonly until: number) { super('The Claude usage limit was reached.'); }
}

export class SignedOutError extends Error {
  route?: string;
  constructor() { super('Claude is signed out.'); }
}

/** Another AI than the owner's Claude plan refused its key. */
export class KeyError extends Error {
  constructor(readonly route: string, readonly provider: string) { super(`${provider} no longer accepts the saved key.`); }
}

/** Another AI than the owner's Claude plan does not answer: it is unreachable or answers with errors. */
export class DownError extends Error {
  constructor(readonly route: string, readonly provider: string, /** The model that failed, or null when nothing of this AI can be reached. */ readonly model: string | null, why: string) {
    super(`${provider} is not answering: ${why}`);
  }
}

/** Not a problem: a backup was stopped in the middle of its work, because the Claude plan has room again. */
export class BackError extends Error {
  readonly back = true;
  constructor() { super('Claude can work again.'); }
}

/** Claude's work was stopped, because it got nowhere or took much too long. It goes on after thinking again. */
export class StalledError extends Error {
  constructor(
    /** The AI gave no answer, a program stood still, or everything moves but never gets done. */
    readonly kind: 'ai' | 'program' | 'long',
    readonly minutes: number, /** Which program it was. */ readonly what = '',
  ) {
    super(kind === 'ai' ? `No answer for ${minutes} minutes` : kind === 'program' ? `${what} got nowhere for ${minutes} minutes` : `Not done after ${minutes} minutes of work`);
  }
}

/** It has to do with who answers, not with the work itself. The same step goes on with whoever can. */
export const aboutAi = (e: unknown): boolean =>
  [LimitError, SignedOutError, KeyError, DownError, BackError].some((x) => e instanceof x);

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * When a limit ends, from words such as "resets 3:45pm (America/New_York)" or "resets Dec 26 at 5pm". Claude Code writes
 * them in this computer's own time zone. Hermes passes on only these words, so there is no better source for its limits.
 */
export function resetIn(message: string, now: number): number | null {
  const m = /\bresets?\s+(?:at\s+)?(?:([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:,?\s+at|,)?\s+)?(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\b/i.exec(message);
  if (!m) return null;
  const month = m[1] ? MONTHS.indexOf(m[1].toLowerCase()) : null;
  if (month === -1) return null;
  const d = new Date(now);
  if (month !== null) d.setMonth(month, Number(m[2]));
  d.setHours((Number(m[3]) % 12) + (m[5].toLowerCase() === 'p' ? 12 : 0), Number(m[4] ?? 0), 0, 0);
  if (d.getTime() <= now) { if (month === null) d.setDate(d.getDate() + 1); else if (now - d.getTime() > 180 * DAY) d.setFullYear(d.getFullYear() + 1); }
  // Limits of a plan last a week at most. Anything else was read wrongly.
  return d.getTime() > now && d.getTime() < now + 8 * DAY ? d.getTime() : null;
}

/** Turns an agent's error text into a limit or sign-in error when it is one. */
export function classify(message: string, now: number, resetsAt?: number): Error {
  if (/not logged in|please run \/login|logged[ -]?out|authentication_error|invalid (?:bearer|authentication)|oauth token (?:has )?(?:expired|revoked)/i.test(message)) return new SignedOutError();
  if (resetsAt || /(?:usage|session|weekly|rate|5-hour|plan|spend)[ -]limit|hit your (?:[\w-]+ )?limit|limit reached|out of usage credits|\b429\b|too many requests/i.test(message)) {
    return new LimitError(resetsAt && resetsAt > now ? resetsAt : resetIn(message, now) ?? now + HOUR);
  }
  return new Error(message.trim().slice(0, 600) || 'The agent stopped without an answer.');
}
