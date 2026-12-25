import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { LimitError } from '../../src/main/agents/errors';
import { Hermes } from '../../src/main/agents/hermes';
import { run } from '../../src/main/proc';
import { CLAUDE_ROUTE } from '../../src/main/providers/router';
import { startLlm, textOf } from '../mocks/llm.mjs';
import { real } from './find';

const home = mkdtempSync(join(tmpdir(), 'hydrogen-hermes-'));
type Step = { tool?: { name: string; input: unknown }; text?: string; limit?: boolean };
let script: (r: any) => Step = () => ({ text: '{}' });
let llm: Awaited<ReturnType<typeof startLlm>>;
let hermes: Hermes;
const shape = z.object({ idea: z.string() });

beforeAll(async () => {
  if (!real.hermes) return;
  llm = await startLlm((r: any) => script(r));
  hermes = new Hermes(() => real.hermes, home, () => real.claude);
  await hermes.configure();
}, 700_000); // Hermes downloads its own parts for a new folder first, as in chat.test.ts.
afterAll(() => llm?.close());

describe.skipIf(!real.hermes)('the real Hermes Agent', () => {
  it('is set up to answer through Claude Code, with room to remember', () => {
    const config = readFileSync(join(home, 'config.yaml'), 'utf8');
    expect(config).toContain('claude-subscription-directsdk-experimental');
    expect(config).toMatch(/memory_char_limit: '?12000/);
  });

  it('can be set up again in the same folder, as every next single video does', async () => {
    await new Hermes(() => real.hermes, home, () => real.claude).configure();
  }, 700_000);

  it('knows the channel brief, remembers, repairs a bad answer, and has no shell', async () => {
    // The model is swapped for a stand-in here. Everything else is Hermes itself.
    for (const [k, v] of [['model.provider', 'custom'], ['model.base_url', `${llm.url}/v1`], ['model.default', 'mock'], ['model.api_key', 'x']]) {
      await run(real.hermes!, ['config', 'set', k, v], { env: { ...process.env, HERMES_HOME: home } });
    }
    hermes.writeSoul('You run a channel about deep sea creatures.');
    let n = 0;
    // Hermes also makes small side requests, such as naming the session. Those carry no tools.
    script = (r) => (!r.tools?.length ? { text: 'A title' } : [
      { tool: { name: 'memory', input: { action: 'add', target: 'memory', content: 'Short hooks beat long intros.' } } },
      { text: 'Sorry, no JSON here.' },
      { text: 'Here you go:\n```json\n{"idea":"The glass squid"}\n```' },
    ][n++] ?? { text: '{"idea":"extra"}' });
    expect(await hermes.ask('What next?', shape)).toEqual({ idea: 'The glass squid' });
    expect(textOf(llm.seen.find((r: any) => r.tools?.length))).toContain('deep sea creatures');
    const tools = llm.seen.find((r: any) => r.tools?.length).tools.map((t: any) => t.function.name);
    expect(tools).toContain('memory');
    for (const t of ['terminal', 'write_file', 'execute_code', 'web_search', 'browser_navigate']) expect(tools).not.toContain(t);

    script = () => ({ text: '{"idea":"Next"}' });
    await hermes.ask('And after that?', shape);
    expect(textOf(llm.seen.findLast((r: any) => r.tools?.length))).toContain('Short hooks beat long intros.');
  });

  it('thinks with another AI when a question says so', async () => {
    const other = await startLlm((r: any) => (r.tools?.length ? { text: '{"idea":"From elsewhere"}' } : { text: 'A title' }));
    try {
      const via = { ...CLAUDE_ROUTE, id: 'custom' as const, quick: 'other-model', effort: 'low' as const, openai: { url: `${other.url}/v1`, key: 'door' } };
      const before = llm.seen.length;
      expect(await hermes.ask('What next?', shape, { via })).toEqual({ idea: 'From elsewhere' });
      expect(other.seen.filter((r: any) => r.tools?.length).every((r: any) => r.model === 'other-model')).toBe(true);
      expect(textOf(other.seen.find((r: any) => r.tools?.length))).toContain('deep sea creatures');
      expect(llm.seen.length).toBe(before); // Not a word of it goes to the usual one.
    } finally { other.close(); }
  });

  it('reports a usage limit as a limit', async () => {
    script = () => ({ limit: true });
    await expect(hermes.ask('What next?', shape)).rejects.toBeInstanceOf(LimitError);
  });
});
