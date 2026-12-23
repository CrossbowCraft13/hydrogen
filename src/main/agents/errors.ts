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

const HOUR = 3_600_000;

/** Turns an agent's error text into a limit or sign-in error when it is one. */
export function classify(message: string, now: number, resetsAt?: number): Error {
  if (/not logged in|please run \/login|logged[ -]?out|authentication_error|invalid (?:bearer|authentication)|oauth token (?:has )?(?:expired|revoked)/i.test(message)) return new SignedOutError();
  if (resetsAt || /(?:usage|session|weekly|rate|5-hour|plan)[ -]limit|hit your limit|limit reached|\b429\b|too many requests/i.test(message)) {
    return new LimitError(resetsAt && resetsAt > now ? resetsAt : now + HOUR);
  }
  return new Error(message.trim().slice(0, 600) || 'The agent stopped without an answer.');
}
