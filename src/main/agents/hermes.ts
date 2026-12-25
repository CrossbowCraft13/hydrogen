import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { agentEnv, run } from '../proc';
import { CLAUDE_ROUTE, type Route } from '../providers/router';
import { classify } from './errors';

/** Hermes' official plugin that answers through the user's own signed-in Claude Code. */
export const CLAUDE_PLUGIN = 'claude-subscription-directsdk';
const PROVIDER = 'claude-subscription-directsdk-experimental';

export interface AskOptions { signal?: AbortSignal; via?: Route; timeoutMs?: number }

/**
 * Hermes Agent with its own home folder, so its memory is about this channel only and any
 * other Hermes on the computer is left alone.
 */
export class Hermes {
  constructor(
    private readonly bin: () => string | null,
    readonly home: string,
    private readonly claudeBin: () => string | null,
    private readonly env: NodeJS.ProcessEnv = {},
  ) { mkdirSync(home, { recursive: true }); }

  private vars(): NodeJS.ProcessEnv {
    const claude = this.claudeBin();
    return agentEnv({
      HERMES_HOME: this.home, HERMES_NONINTERACTIVE: '1', PYTHONUTF8: '1',
      ...(claude ? { CLAUDE_SUBSCRIPTION_DIRECTSDK_COMMAND: claude } : {}),
      ...this.env,
    });
  }

  private command(): string {
    const bin = this.bin();
    if (!bin) throw new Error('Hermes is not installed.');
    return bin;
  }

  /**
   * The first command in a new folder makes Hermes download its own parts for it, which takes minutes on a slow computer.
   * Cut off or failed, the next command starts with parts missing. So it gets the time it needs, and a second try.
   */
  private async prepare(bin: string, env: NodeJS.ProcessEnv): Promise<string> {
    for (let attempt = 0; ; attempt++) {
      const r = await run(bin, ['plugins', 'list', '--json'], { env, timeoutMs: 20 * 60_000 });
      if (r.code === 0) return r.stdout;
      const said = `${r.stderr}\n${r.stdout}`.trim();
      // Hermes tells the reason first. What follows is only what broke because of it.
      if (attempt >= 1) throw new Error(`Hermes could not get ready: ${(said.split(/\r?\n/).filter((l) => /^hermes:|error/i.test(l)).slice(0, 4).join(' ') || said.slice(-300)).slice(0, 600)}`);
    }
  }

  /** Gets Hermes ready, with its connection to the owner's Claude plan when that is used. Safe to run again. */
  async configure(claude = true) {
    const bin = this.command();
    const env = this.vars();
    const plugins = await this.prepare(bin, env);
    // The usual list is a table that shortens long names, this one among them. Only --json has them in full.
    if (claude && !plugins.includes(PROVIDER)) {
      const r = await run(bin, ['plugins', 'install', CLAUDE_PLUGIN], { env, timeoutMs: 5 * 60_000 });
      // Single videos share this folder, so another one may have added it a moment ago.
      if (r.code !== 0 && !/already\s+exists/.test(`${r.stderr}\n${r.stdout}`)) throw new Error(`Hermes could not add its Claude connection: ${(r.stderr || r.stdout).trim().slice(-300)}`);
    }
    for (const [key, value] of [
      ...(claude ? [['model.provider', PROVIDER], ['model.default', 'sonnet']] : []),
      ['memory.memory_char_limit', '12000'], ['memory.user_char_limit', '4000'],
    ]) {
      const r = await run(bin, ['config', 'set', key, value], { env, timeoutMs: 60_000 });
      if (r.code !== 0) throw new Error(`Hermes could not be configured (${key}).`);
    }
  }

  /**
   * Hermes reads SOUL.md at the start of every session. The channel brief goes here,
   * so it can never fall out of memory.
   */
  writeSoul(text: string) { writeFileSync(join(this.home, 'SOUL.md'), text); }

  async ask<T>(prompt: string, schema: z.ZodType<T>, o: AskOptions = {}): Promise<T> {
    const shape = JSON.stringify(z.toJSONSchema(schema, { target: 'draft-7' }));
    let request = `${prompt}\n\nReply with one JSON object that matches this schema, and nothing else:\n${shape}`;
    for (let attempt = 0; ; attempt++) {
      const answer = await this.chat(request, o);
      try { return schema.parse(extractJson(answer)); } catch (e) {
        if (attempt >= 1) throw new Error('Hermes answered in a form Hydrogen could not read.');
        const why = e instanceof z.ZodError ? z.prettifyError(e) : (e as Error).message;
        request = `${prompt}\n\nYour last reply could not be used:\n${why}\n\nReply again with only the JSON object, matching this schema:\n${shape}`;
      }
    }
  }

  /** The owner's Claude plan is Hermes' own setting. Anything else is named for this one question. */
  private modelArgs(via: Route): string[] {
    const effort = via.effort === 'auto' ? [] : ['--reasoning', via.effort];
    return via.openai ? ['--provider', 'custom', '--base-url', via.openai.url, '--api-key', via.openai.key, '--model', via.quick, ...effort] : effort;
  }

  private async chat(prompt: string, o: AskOptions): Promise<string> {
    const file = join(this.home, `query-${randomUUID()}.txt`);
    writeFileSync(file, prompt);
    try {
      const r = await run(this.command(), [
        'chat', '--query-file', file, '--format', 'stream-json', '--source', 'tool',
        // Memory and skills only. Viewer comments pass through here, so Hermes gets no shell, files or web.
        '--toolsets', 'memory,skills', '--max-turns', '16', ...this.modelArgs(o.via ?? CLAUDE_ROUTE),
      ], { env: this.vars(), cwd: this.home, timeoutMs: o.timeoutMs ?? 20 * 60_000, signal: o.signal });
      const events = r.stdout.split(/\r?\n/).flatMap((l) => { try { return l.startsWith('{') ? [JSON.parse(l)] : []; } catch { return []; } });
      const result = events.findLast((e) => e.type === 'result');
      const text = String(result?.result ?? result?.text ?? '');
      if (r.code !== 0 || !result || result.is_error || result.failed) {
        throw classify(String(result?.error ?? '') || text || r.stderr || r.stdout.slice(-600), Date.now());
      }
      return text;
    } finally { rmSync(file, { force: true }); }
  }
}

/** Finds the JSON object in a reply, with or without a code fence or words around it. */
export function extractJson(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('There was no JSON object in the reply.');
  return JSON.parse(text.slice(start, end + 1));
}
