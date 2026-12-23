import { describe, expect, it } from 'vitest';
import { windowsPower } from '../../src/main/power';
import { run } from '../../src/main/proc';

const ps = async (script: string) => (await run('powershell.exe', ['-NoProfile', '-Command', script], { env: Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toLowerCase() !== 'psmodulepath')), timeoutMs: 60_000 })).stdout.trim();

describe.skipIf(process.platform !== 'win32')('power control on Windows', () => {
  const power = windowsPower("C:\\Program Files\\It's Hydrogen\\Hydrogen.exe");

  it('asks Windows what this computer can do', async () => {
    const can = await power.abilities();
    console.log('Power abilities:', can);
    expect(typeof can.sleep).toBe('boolean');
    expect(typeof can.modern).toBe('boolean');
    expect(typeof await power.busy()).toBe('boolean');
  });

  it('may wake the computer once it is allowed to', async () => {
    await power.allowWake();
    expect((await power.abilities()).wakeTimers).toBe('on');
  });

  it('sets one alarm, moves it, and takes it away', async () => {
    const task = () => ps("$t = Get-ScheduledTask -TaskName 'Hydrogen wake up' -ErrorAction SilentlyContinue; if ($t) { $i = $t | Get-ScheduledTaskInfo; \"$($t.Settings.WakeToRun)|$($t.Settings.StartWhenAvailable)|$($t.Actions[0].Execute)|$($t.Actions[0].Arguments)|$([DateTimeOffset]::new($i.NextRunTime).ToUnixTimeSeconds())\" }");
    const at = Math.ceil(Date.now() / 1000) * 1000 + 3 * 3_600_000;
    try {
      await power.alarm(at - 3_600_000);
      await power.alarm(at);
      expect(await task()).toBe(`True|True|C:\\Program Files\\It's Hydrogen\\Hydrogen.exe|--hidden|${at / 1000}`);
    } finally { await power.alarm(null); }
    expect(await task()).toBe('');
    await power.alarm(null); // Nothing there is fine too.
  });
});
