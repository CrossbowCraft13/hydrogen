import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fingerprint, Gateway } from '../../src/main/providers/gateway';

/** A small program in the shape of the real one: it answers with a value from a part that npm would install. */
const APP = `import { createServer } from 'node:http';
import { word } from 'part';
createServer((q, r) => { if (q.url === '/die') process.exit(3); r.end(JSON.stringify({ ok: true, word, host: process.env.HOST, data: process.env.DATABASE, pid: process.pid })); }).listen(Number(process.env.PORT), process.env.HOST);`;

describe('DeepAI Gateway', () => {
  let home: string;
  let web: Server;
  let files: Map<string, Buffer>;
  let source: { archive: string; files: string; registry: string };
  let gateway: Gateway;
  const pack = (dir: string, top: string) => { execFileSync('tar', ['-czf', join(home, `${top}.tgz`), '-C', dir, top]); return readFileSync(join(home, `${top}.tgz`)); };

  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), 'hydrogen-gateway-'));
    files = new Map();
    web = createServer((q, r) => { const f = files.get(q.url!); if (!f) r.statusCode = 404; r.end(f); });
    await new Promise<void>((r) => web.listen(0, '127.0.0.1', r));
    const at = `http://127.0.0.1:${(web.address() as AddressInfo).port}/`;
    mkdirSync(join(home, 'npm', 'package'), { recursive: true });
    writeFileSync(join(home, 'npm', 'package', 'package.json'), '{"name":"part","type":"module","main":"index.js"}');
    writeFileSync(join(home, 'npm', 'package', 'index.js'), 'export const word = "hello";');
    const part = pack(join(home, 'npm'), 'package');
    files.set('/part/-/part-1.0.0.tgz', part);
    const app = join(home, 'git', 'deepai-gateway-abc');
    mkdirSync(join(app, 'src'), { recursive: true });
    writeFileSync(join(app, 'server.js'), APP);
    writeFileSync(join(app, 'src', 'x.js'), '');
    writeFileSync(join(app, 'package.json'), '{"type":"module"}');
    writeFileSync(join(app, 'package-lock.json'), JSON.stringify({ packages: { '': {}, 'node_modules/part': { resolved: 'https://registry.npmjs.org/part/-/part-1.0.0.tgz', integrity: `sha512-${createHash('sha512').update(part).digest('base64')}` } } }));
    files.set('/app.tgz', pack(join(home, 'git'), 'deepai-gateway-abc'));
    source = { archive: `${at}app.tgz`, files: fingerprint(app), registry: at };
    gateway = new Gateway(join(home, 'programs'), join(home, 'data'), source);
  });
  afterEach(async () => { await gateway.stop(); web.close(); web.closeAllConnections(); rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
  const ask = async (url: string) => (await fetch(url)).json() as Promise<Record<string, string>>;

  it('installs itself once, runs for this computer only, and comes back after a crash', async () => {
    const [url, same] = await Promise.all([gateway.start(), gateway.start()]);
    expect(same).toBe(url);
    const first = await ask(url);
    expect(first).toMatchObject({ word: 'hello', host: '127.0.0.1', data: join(home, 'data', 'deepai.db') });
    expect(await gateway.start()).toBe(url);
    expect((await ask(url)).pid).toBe(first.pid);
    await fetch(`${url}/die`).catch(() => {});
    await new Promise((r) => setTimeout(r, 300));
    files.clear(); // The second start needs no download.
    expect((await ask(await gateway.start())).pid).not.toBe(first.pid);
    expect(readdirSync(join(home, 'programs'))).toHaveLength(1);
    writeFileSync(join(home, 'data', 'deepai.db'), 'sign-in');
    await gateway.remove();
    expect(existsSync(join(home, 'data'))).toBe(false);
  });

  it('throws away anything that is not the version that was checked', async () => {
    const other = new Gateway(join(home, 'programs'), join(home, 'data'), { ...source, files: '0'.repeat(64) });
    await expect(other.start()).rejects.toThrow('not the expected version');
    files.set('/part/-/part-1.0.0.tgz', Buffer.concat([files.get('/part/-/part-1.0.0.tgz')!, Buffer.from('x')]));
    await expect(gateway.start()).rejects.toThrow('did not match its checksum');
    files.delete('/app.tgz');
    await expect(gateway.start()).rejects.toThrow('answered 404');
    expect(readdirSync(join(home, 'programs'))).toEqual([]);
  });
});
