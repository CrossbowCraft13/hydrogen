import { chmodSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { Messenger, type Saved } from '../../src/main/messenger';
import { startTelegram } from '../mocks/telegram.mjs';

it.skipIf(process.platform === 'win32')('leaves nothing behind when it is disconnected, even if a helper of Hermes still writes for a while', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hydrogen-disconnect-'));
  const home = join(dir, 'messages');
  const hermes = join(dir, 'hermes');
  // The helper is in a group of its own, so ending Hermes does not end it.
  writeFileSync(hermes, '#!/bin/bash\nsetsid bash -c \'for i in $(seq 30); do mkdir -p "$HERMES_HOME/logs"; echo x >> "$HERMES_HOME/logs/helper.log"; sleep .1; done\' > /dev/null 2>&1 &\necho "telegram connected"\nsleep 60\n');
  chmodSync(hermes, 0o755);
  const service = await startTelegram();
  let saved: Saved | null = null;
  const m = new Messenger({ hermes: () => hermes, home, load: () => saved, save: (s) => { saved = s; }, outbox: { get: () => [], set: () => {} }, changed: () => {}, heard: async () => null, config: { base_url: `${service.url}/bot` } });
  try {
    await m.connect('telegram', '123:good', '');
    await vi.waitFor(() => expect(m.status().phase).toBe('pairing'), 10_000);
    await m.disconnect();
    expect(existsSync(home)).toBe(false);
    await new Promise((r) => setTimeout(r, 3200)); // The helper is done by now.
    expect(existsSync(home)).toBe(false);
  } finally { m.stop(); service.close(); }
});
