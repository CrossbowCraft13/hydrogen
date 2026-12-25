import { run } from './proc';
import type { PowerStatus } from '../shared/types';

/** What Windows can do on this computer. */
export interface Abilities { sleep: boolean; modern: boolean; wakeTimers: 'on' | 'off' | 'unknown' }

export interface PowerSystem {
  abilities: () => Promise<Abilities>;
  /** What other programs ask of Windows: nothing, only that the computer stays on, or something a person may be watching or hearing. */
  busy: () => Promise<'no' | 'background' | 'yes'>;
  sleep: (modern: boolean) => Promise<void>;
  /** Sets the one alarm that wakes the computer, or clears it. */
  alarm: (at: number | null) => Promise<void>;
  allowWake: () => Promise<void>;
}

export interface PowerDeps {
  system: PowerSystem | null;
  on: () => boolean;
  /** The owner does not want to wait for other programs. */
  anyway: () => boolean;
  /** Some channel is working, or something else in Hydrogen must not be cut off. */
  working: () => boolean;
  /** When the next work starts, or null when nothing is planned without the owner. */
  next: () => number | null;
  /** Seconds since the mouse or keyboard was used. */
  idle: () => number;
  say: (text: 'sleep' | 'soon' | 'awake', until: number | null) => Promise<void> | void;
  changed: () => void;
  now?: () => number;
}

const MIN = 60_000;
/** Someone may still be at the computer. */
const IDLE_SECONDS = 5 * 60;
/** Audio tools ask Windows to stay on for as long as they are open, even in silence. A download does too. After this long they no longer count. */
const BACKGROUND_SECONDS = 30 * 60;
const COUNTDOWN = MIN;
/** Sleeping for less than this is not worth it. */
const SHORTEST = 15 * MIN;
/** A little early, so the work starts on time. */
const EARLY = MIN;
/** How long to leave another program alone before asking Windows again. Asking takes a moment of work. */
const RETRY = MIN;
/** How long to stay up after waking, in case nothing is ready yet. */
const SETTLE = 4 * MIN;

/**
 * The power button. When it is lit, the computer sleeps while there is nothing to do and wakes for the next piece of work.
 * It never sleeps while Hydrogen works, someone uses the computer, or another program is busy, and never when it could not wake again.
 */
export class Power {
  private can: Abilities | null = null;
  private asked = false;
  private sleepAt: number | null = null;
  private quietSince: number | null = null;
  private upUntil = 0;
  private askAgain = 0;
  private heldBy: PowerStatus['held'] = null;
  private asleep = false;
  private ticking = false;
  private readonly now: () => number;

  constructor(private readonly d: PowerDeps) { this.now = d.now ?? Date.now; }

  async look() {
    this.asked = true;
    this.can = this.d.system ? await this.d.system.abilities().catch(() => null) : null;
    this.d.changed();
  }

  private problem(): string | null {
    if (!this.d.system) return 'Power control works on Windows.';
    if (!this.asked || !this.can) return this.asked ? 'Windows did not say whether this computer can sleep.' : null;
    return this.can.sleep || this.can.modern ? null : 'This computer cannot sleep, or sleep is switched off in its BIOS.';
  }

  status(): PowerStatus { return { problem: this.problem(), wakeBlocked: this.can?.wakeTimers === 'off', sleepAt: this.sleepAt, wakeAt: this.d.next(), held: this.d.on() && !this.d.anyway() ? this.heldBy : null }; }

  /** Whether another program wants the computer to stay on. The owner is told, because Windows does not say so anywhere. */
  private async held(now: number): Promise<boolean> {
    if (this.d.anyway()) return false;
    if (now < this.askAgain) return true;
    const busy = await this.d.system!.busy().catch(() => 'yes' as const);
    if (busy === 'no' || (busy === 'background' && this.d.idle() >= BACKGROUND_SECONDS)) return false;
    this.askAgain = now + RETRY;
    this.heldBy = { at: now, background: busy === 'background' };
    this.d.changed();
    return true;
  }

  /** Called every few seconds. */
  async tick() {
    if (this.ticking || this.asleep) return;
    this.ticking = true;
    try { await this.decide(); } finally { this.ticking = false; }
  }

  private async decide() {
    const { d } = this;
    const now = this.now();
    if (!d.on()) { this.cancel(); return; }
    if (!this.asked) await this.look();
    const next = d.next();
    const may = !d.working() && d.idle() >= (this.sleepAt ? 5 : IDLE_SECONDS) && now >= this.upUntil && !this.problem() && this.can?.wakeTimers !== 'off' && (next === null || next - now > SHORTEST);
    if (!may) { this.cancel(); return; }
    this.quietSince ??= now;
    if (this.sleepAt === null) {
      // Between two steps of work there can be a short pause.
      if (now - this.quietSince < 30_000 || await this.held(now)) return;
      this.sleepAt = now + COUNTDOWN;
      await d.say('soon', next);
      d.changed();
      return;
    }
    if (now < this.sleepAt) return;
    if (await this.held(now)) { this.cancel(); return; }
    try { await d.system!.alarm(next === null ? null : next - EARLY); } catch (e) { // Without an alarm it would sleep on forever.
      this.cancel();
      this.upUntil = now + 60 * MIN;
      throw e;
    }
    await d.say('sleep', next);
    if (d.working() || d.idle() < 5) { this.cancel(); return; }
    this.sleepAt = null;
    this.heldBy = null;
    this.asleep = true;
    d.changed();
    // Windows answers when the computer is awake again, or at once when it only turns the screen off.
    try { await d.system!.sleep(this.can!.modern && !this.can!.sleep); } catch (e) { this.asleep = false; this.upUntil = now + 30 * MIN; throw e; }
    // In case no message about waking up comes.
    if (this.asleep && this.now() - now > 2 * MIN) await this.woke();
    else if (this.asleep) setTimeout(() => { if (this.asleep) void this.woke(); }, 10 * MIN).unref?.();
  }

  private cancel() {
    this.quietSince = null;
    if (this.sleepAt === null) return;
    this.sleepAt = null;
    this.d.changed();
  }

  /** The computer is awake again. */
  async woke() {
    const mine = this.asleep;
    this.asleep = false;
    this.cancel();
    this.upUntil = this.now() + SETTLE;
    if (mine) await this.d.say('awake', null);
  }

  /** The owner wants the computer to stay on for now. */
  stayAwake() { this.cancel(); this.upUntil = this.now() + 60 * MIN; this.d.changed(); }

  async allowWake() { await this.d.system?.allowWake(); await this.look(); if (this.can?.wakeTimers === 'off') throw new Error('Windows did not allow it. Turn on "Allow wake timers" in the power options.'); }

  async off() { this.cancel(); this.heldBy = null; await this.d.system?.alarm(null).catch(() => {}); }
}

const TASK = 'Hydrogen wake up';

/** Asks Windows through its own power functions. The answers of powercfg are translated on many computers, so they are not used. */
const NATIVE = `Add-Type -Namespace Hydrogen -Name Power -MemberDefinition @'
[DllImport("powrprof.dll")] public static extern uint CallNtPowerInformation(int level, IntPtr input, uint inputSize, byte[] output, uint outputSize);
[DllImport("powrprof.dll")] public static extern uint PowerGetActiveScheme(IntPtr root, out IntPtr scheme);
[DllImport("powrprof.dll")] public static extern uint PowerReadACValueIndex(IntPtr root, IntPtr scheme, ref Guid group, ref Guid setting, out uint value);
[DllImport("user32.dll")] public static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr w, IntPtr l, uint flags, uint timeout, out IntPtr result);
'@
`;
/** The loudest sound of the next two seconds on any speaker, from 0 to 1. An open but silent stream counts as nothing. */
const SOUND = `Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices; using System.Threading;
namespace Hydrogen {
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class Devices { }
  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IDevices { [PreserveSig] int EnumAudioEndpoints(int flow, int states, out IList list); }
  [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IList { [PreserveSig] int GetCount(out int n); [PreserveSig] int Item(int i, out IDevice d); }
  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IDevice { [PreserveSig] int Activate(ref Guid id, int context, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o); }
  [ComImport, Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IMeter { [PreserveSig] int GetPeakValue(out float peak); }
  public static class Sound {
    public static float Loudest() {
      IList list; int n; float most = 0;
      if (((IDevices)(object)new Devices()).EnumAudioEndpoints(0, 1, out list) != 0 || list.GetCount(out n) != 0) return 0;
      var meters = new System.Collections.Generic.List<IMeter>();
      for (int i = 0; i < n; i++) {
        IDevice d; object o; var id = typeof(IMeter).GUID;
        if (list.Item(i, out d) == 0 && d.Activate(ref id, 23, IntPtr.Zero, out o) == 0) meters.Add((IMeter)o);
      }
      for (int t = 0; t < 20 && meters.Count > 0; t++) {
        foreach (var m in meters) { float p; if (m.GetPeakValue(out p) == 0 && p > most) most = p; }
        Thread.Sleep(100);
      }
      return most;
    }
  }
}
'@
`;
/** About -40 dB. The noise of a microphone that is passed on to the speakers stays below it. */
const AUDIBLE = 1;
const quote = (s: string) => `'${s.replace(/'/g, "''")}'`;

export function windowsPower(exe: string): PowerSystem {
  const ps = async (script: string, timeoutMs = 60_000) => {
    const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', `$ErrorActionPreference = 'Stop'\n${script}`], { env: powershellEnv(), timeoutMs });
    if (r.code !== 0) throw new Error(`Windows refused: ${(r.stderr || r.stdout).trim().slice(0, 300)}`);
    return r.stdout.trim();
  };
  return {
    abilities: async () => {
      // SYSTEM_POWER_CAPABILITIES: byte 3 to 5 are the sleep states S1 to S3, byte 20 says that it sleeps the modern way.
      const out = await ps(`${NATIVE}$b = New-Object byte[] 76
$r = [Hydrogen.Power]::CallNtPowerInformation(4, [IntPtr]::Zero, 0, $b, 76)
if ($r -ne 0) { throw "code $r" }
$scheme = [IntPtr]::Zero; $v = [uint32]9
[void][Hydrogen.Power]::PowerGetActiveScheme([IntPtr]::Zero, [ref]$scheme)
$group = [Guid]'238c9fa8-0aad-41ed-83f4-97be242c8f20'; $setting = [Guid]'bd3b718a-0680-4d9d-8ab2-e1d2b4ac806d'
if ([Hydrogen.Power]::PowerReadACValueIndex([IntPtr]::Zero, $scheme, [ref]$group, [ref]$setting, [ref]$v) -ne 0) { $v = 9 }
"$([int]($b[3] -or $b[4] -or $b[5])) $([int]$b[20]) $v"`);
      const [sleep, modern, timers] = out.split(/\s+/).slice(-3).map(Number);
      // 2 lets only Windows' own important updates wake the computer.
      return { sleep: sleep === 1, modern: modern === 1, wakeTimers: timers === 1 ? 'on' : timers === 0 || timers === 2 ? 'off' : 'unknown' };
    },
    // SystemExecutionState: 1 is "system required", 2 is "display required", 0x40 is away mode. Hydrogen's own request is gone by now.
    busy: async () => {
      const state = Number(await ps(`${NATIVE}$b = New-Object byte[] 4
[void][Hydrogen.Power]::CallNtPowerInformation(16, [IntPtr]::Zero, 0, $b, 4)
[BitConverter]::ToUInt32($b, 0)`));
      if (state & 0x42) return 'yes';
      if (!(state & 1)) return 'no';
      // In percent and whole, because many languages write a comma in numbers.
      return Number(await ps(`${SOUND}[int][Math]::Floor([Hydrogen.Sound]::Loudest() * 100)`)) >= AUDIBLE ? 'yes' : 'background';
    },
    sleep: async (modern) => {
      if (modern) await ps(`${NATIVE}$r = [IntPtr]::Zero
[void][Hydrogen.Power]::SendMessageTimeout([IntPtr]0xffff, 0x0112, [IntPtr]0xF170, [IntPtr]2, 2, 5000, [ref]$r)`);
      // The last value says that alarms may still wake it.
      else await ps(`Add-Type -AssemblyName System.Windows.Forms
if (-not [System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false)) { throw 'The computer did not go to sleep.' }`, 24 * 3_600_000);
    },
    alarm: async (at) => {
      if (at === null) { // Without the last line, PowerShell calls it a failure when there was no alarm.
        await ps(`$t = Get-ScheduledTask -TaskName ${quote(TASK)} -ErrorAction SilentlyContinue
if ($t) { $t | Unregister-ScheduledTask -Confirm:$false }
exit 0`);
        return;
      }
      // The time is given as seconds since 1970, so neither the language nor the time zone matters.
      await ps(`$when = [DateTimeOffset]::FromUnixTimeSeconds(${Math.ceil(at / 1000)}).LocalDateTime
$action = New-ScheduledTaskAction -Execute ${quote(exe)} -Argument '--hidden'
$trigger = New-ScheduledTaskTrigger -Once -At $when
$settings = New-ScheduledTaskSettingsSet -WakeToRun -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero)
[void](Register-ScheduledTask -TaskName ${quote(TASK)} -Description 'Wakes the computer when Hydrogen has work to do. Managed by the power button in Hydrogen.' -Action $action -Trigger $trigger -Settings $settings -Force)`);
    },
    allowWake: async () => { await ps(`powercfg /setacvalueindex scheme_current 238c9fa8-0aad-41ed-83f4-97be242c8f20 bd3b718a-0680-4d9d-8ab2-e1d2b4ac806d 1
if ($LASTEXITCODE -ne 0) { throw 'powercfg failed' }
powercfg /setactive scheme_current`); },
  };
}

/** PowerShell 5 stumbles over the module folders of a newer PowerShell. */
const powershellEnv = (): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toLowerCase() !== 'psmodulepath'));
