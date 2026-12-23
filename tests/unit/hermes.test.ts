import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { Hermes } from '../../src/main/agents/hermes';
import { agentEnv } from '../../src/main/proc';

/** A stand-in for the hermes command whose first starts in a new folder can fail, as they do on a bad connection. */
function broken(times: number) {
  const dir = mkdtempSync(join(tmpdir(), 'hydrogen-ready-'));
  const bin = join(dir, 'hermes');
  writeFileSync(join(dir, 'left'), String(times));
  writeFileSync(bin, `#!/bin/sh
echo "$*" >> '${dir}/calls'
n=$(cat '${dir}/left')
if [ "$n" -gt 0 ]; then echo $((n - 1)) > '${dir}/left'; echo 'hermes: dependency sync failed: no connection' >&2; echo 'Traceback' >&2; echo "ModuleNotFoundError: No module named 'ruamel'" >&2; exit 1; fi
echo ok
`);
  chmodSync(bin, 0o755);
  return { hermes: new Hermes(() => bin, join(dir, 'home'), () => null), calls: () => (existsSync(join(dir, 'calls')) ? readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n') : []) };
}

describe.skipIf(process.platform === 'win32')('getting Hermes ready', () => {
  it('tries again when its own parts did not arrive, before it changes anything', async () => {
    const h = broken(1);
    await h.hermes.configure();
    expect(h.calls().slice(0, 3)).toEqual(['plugins list', 'plugins list', expect.stringMatching(/^plugins install /)]);
  });

  it('says the reason, and stops, when that does not help', async () => {
    const h = broken(5);
    await expect(h.hermes.configure(false)).rejects.toThrow('Hermes could not get ready: hermes: dependency sync failed: no connection');
    expect(h.calls()).toEqual(['plugins list', 'plugins list']);
  });
});

describe('the surroundings of the agents', () => {
  it('leaves out other keys and what npm adds', () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'other');
    vi.stubEnv('npm_config_user_agent', 'npm/11.0.0');
    vi.stubEnv('KEPT', 'yes');
    expect(agentEnv({ MORE: '1' })).toMatchObject({ KEPT: 'yes', MORE: '1' });
    expect(Object.keys(agentEnv()).filter((k) => /^(npm_|anthropic_)/i.test(k))).toEqual([]);
    vi.unstubAllEnvs();
  });
});
