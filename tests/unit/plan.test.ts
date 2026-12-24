import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Claude, planUntil } from '../../src/main/agents/claude';
import { classify, LimitError, resetIn } from '../../src/main/agents/errors';
import { CLAUDE_ROUTE, Router } from '../../src/main/providers/router';
import { DEFAULT_SETTINGS } from '../../src/shared/types';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const now = new Date(2026, 11, 24, 14, 20).getTime();
const at = (day: number, hour: number, minute = 0, month = 11, year = 2026) => new Date(year, month, day, hour, minute).getTime();

describe('when a limit ends', () => {
  it('is read from the words of the error', () => {
    expect(resetIn('You\'ve hit your session limit · resets 3:45pm (America/New_York)', now)).toBe(at(24, 15, 45));
    expect(resetIn('You\'ve hit your limit · resets 2am', now)).toBe(at(25, 2));
    expect(resetIn('resets 12am', now)).toBe(at(25, 0));
    expect(resetIn('You\'ve hit your weekly limit · resets Dec 28 at 5pm (UTC)', now)).toBe(at(28, 17));
    expect(resetIn('resets Dec 28, 5:30pm', now)).toBe(at(28, 17, 30));
    expect(resetIn('resets Jan 1, 9am', at(29, 12))).toBe(at(1, 9, 0, 0, 2027));
  });
  it('is not guessed', () => {
    for (const s of ['You have hit your usage limit', 'resets Nov 3, 9am', 'resets Mar 3, 9am', 'It resets your 3 settings', 'resets sometime']) expect(resetIn(s, now)).toBeNull();
  });
  it('reaches the engine with every kind of limit', () => {
    const limit = (s: string) => { const e = classify(s, now); expect(e).toBeInstanceOf(LimitError); return (e as LimitError).until; };
    expect(limit('You\'ve hit your session limit · resets 7pm')).toBe(at(24, 19));
    expect(limit('You\'ve hit your Opus limit · resets 7pm')).toBe(at(24, 19));
    expect(limit('You\'ve hit your monthly spend limit')).toBe(now + HOUR);
    expect(limit('You\'re out of usage credits.')).toBe(now + HOUR);
    expect(classify('The scene file is broken', now)).not.toBeInstanceOf(LimitError);
  });
});

describe('how full the plan is', () => {
  const w = (utilization: number | null, inMs: number) => ({ utilization, resets_at: new Date(now + inMs).toISOString() });
  it('waits for the last of the limits that are reached', () => {
    expect(planUntil({ five_hour: w(100, HOUR), seven_day: w(60, 3 * DAY) }, 'opus', now)).toBe(now + HOUR + MIN);
    expect(planUntil({ five_hour: w(100, HOUR), seven_day: w(100, 3 * DAY) }, 'opus', now)).toBe(now + 3 * DAY + MIN);
    expect(planUntil({ five_hour: w(99, HOUR), seven_day: w(10, DAY) }, 'opus', now)).toBeNull();
    expect(planUntil({ five_hour: w(100, -HOUR) }, 'opus', now)).toBeNull(); // Refreshed since.
  });
  it('looks only at the models that Hydrogen uses', () => {
    expect(planUntil({ five_hour: w(5, HOUR), seven_day_opus: w(100, DAY) }, 'opus', now)).toBe(now + DAY + MIN);
    expect(planUntil({ five_hour: w(5, HOUR), seven_day_opus: w(100, DAY) }, 'sonnet', now)).toBeNull();
    expect(planUntil({ five_hour: w(5, HOUR), model_scoped: [{ display_name: 'Fable', ...w(100, DAY) }] }, 'opus', now)).toBeNull();
    expect(planUntil({ five_hour: w(5, HOUR), model_scoped: [{ display_name: 'Opus', ...w(100, DAY) }] }, 'opus', now)).toBe(now + DAY + MIN);
  });
  it('says so when it does not know', () => {
    for (const x of [null, undefined, {}, { five_hour: null }, { five_hour: w(null, HOUR) }]) expect(planUntil(x, 'opus', now)).toBeUndefined();
  });
});

describe.skipIf(process.platform === 'win32')('Claude Code and the plan', () => {
  /** A stand-in for the claude command that prints these lines, then stays open for a while. */
  const claude = (lines: object[], wait = 0) => {
    const bin = join(mkdtempSync(join(tmpdir(), 'hydrogen-plan-')), 'claude');
    writeFileSync(bin, `#!/bin/sh\ncat <<'END'\n${lines.map((l) => JSON.stringify(l)).join('\n')}\nEND\nsleep ${wait}\n`);
    chmodSync(bin, 0o755);
    return new Claude(() => bin, { command: '', args: [], env: {} });
  };
  const make = (c: Claude) => c.produce({
    job: { dir: mkdtempSync(join(tmpdir(), 'hydrogen-plan-')), format: 'video', targetSeconds: 6, blender: null, filmcraft: null, media: { ffmpeg: 'x', ffprobe: 'x' }, encoders: [], gpu: false },
    prompt: 'Go.', via: CLAUDE_ROUTE, craft: [], sessionId: null, signal: new AbortController().signal, onSession: () => {}, onActivity: () => {},
  });

  it('asks for the numbers', async () => {
    const until = Date.now() + HOUR;
    const reply = { type: 'control_response', response: { subtype: 'success', request_id: 'plan', response: { rate_limits_available: true, rate_limits: { five_hour: { utilization: 100, resets_at: new Date(until).toISOString() } } } } };
    expect(await claude([reply]).planUntil('opus')).toBe(until + MIN);
    expect(await claude([]).planUntil('opus')).toBeUndefined();
  });
  it('stops at once when it goes on with extra usage, which costs money', async () => {
    const resetsAt = Math.round(Date.now() / 1000) + 7200;
    const event = { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', isUsingOverage: true, resetsAt } };
    const began = Date.now();
    const e = await make(claude([event], 30)).catch((x) => x);
    expect(e).toBeInstanceOf(LimitError);
    expect(e.until).toBe(resetsAt * 1000);
    expect(Date.now() - began).toBeLessThan(10_000);
  });
  it('works on while the plan has room', async () => {
    expect(await make(claude([{ type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning', utilization: 90, resetsAt: 1 } }, { type: 'result', result: 'Done.' }]))).toBe('Done.');
  });
  it('does not take silence for being signed out', async () => {
    expect(await claude([]).account()).toBeNull();
    expect(await claude([{ loggedIn: false }]).account()).toMatchObject({ signedIn: false });
  });
});

it('keeps a usage limit when Claude is signed in again', () => {
  const kv = new Map<string, unknown>();
  const router = new Router({ settings: () => DEFAULT_SETTINGS, get: (k) => (kv.get(k) as any) ?? null, set: (k, v) => { kv.set(k, v); }, secret: () => null, setSecret: () => {}, claudeReady: () => true, changed: () => {}, now: () => now });
  router.limited('claude', now + 10 * MIN, 'access');
  router.accessible('claude');
  expect(router.limitedUntil('claude')).toBeNull();
  router.limited('claude', now + 5 * HOUR);
  router.accessible('claude');
  expect(router.limitedUntil('claude')).toBe(now + 5 * HOUR);
  router.limited('claude', now + 10 * MIN, 'access');
  router.accessible('claude');
  expect(router.limitedUntil('claude')).toBe(now + 5 * HOUR);
  router.clearLimits('claude');
  router.accessible('claude');
  expect(router.limitedUntil('claude')).toBeNull();
});
