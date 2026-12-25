import { constants, setPriority } from 'node:os';
import type { Gear } from '../shared/types';
import type { Limiter } from './gear';

/** What Hydrogen asks Windows directly. It is asked every few seconds, so starting PowerShell for it would cost more than it saves. */
export interface Native {
  limiter: Limiter;
  /** Another app fills the screen that this window is on, and lies above it. */
  covered: (window: Buffer) => boolean;
  /** Some program asks for the screen to stay on. */
  watching: () => boolean;
  /** Changes whenever a controller is used. Windows does not count controllers when it says how long nobody was there. */
  controllers: () => string;
}

const JOB_LIMITS = 2, JOB_PROCESSES = 3, LIMIT_AFFINITY = 0x10;
const MAY_JOIN = 0x101, MAY_CHANGE = 0x200;
const STYLE = -16, EX_STYLE = -20, ABOVE = 3, CLOAKED = 14;
const SIZE_BORDER = 0x40000;
/** See-through, tool, layered and never active: overlays of graphics drivers and chat programs lie over the whole screen all the time. */
const OVERLAY = 0x20 | 0x80 | 0x80000 | 0x8000000;

/**
 * Which processors to use, out of those there are. Low is a quarter. Normal leaves one or two to the owner.
 * The last ones are taken: on processors with two kinds of cores those are the efficient ones.
 */
export function processors(all: bigint, gear: Gear): bigint {
  const bits: bigint[] = [];
  for (let b = 1n; b <= all; b <<= 1n) if (all & b) bits.push(b);
  const n = bits.length;
  const use = gear === 'full' ? n : gear === 'low' ? Math.floor(n / 4) : n - (n >= 8 ? 2 : n >= 4 ? 1 : 0);
  return bits.slice(-Math.max(1, use)).reduce((a, b) => a | b, 0n);
}

const PRIORITY: Record<Gear, number> = { low: constants.priority.PRIORITY_LOW, normal: constants.priority.PRIORITY_BELOW_NORMAL, full: constants.priority.PRIORITY_NORMAL };

export async function windowsNative(): Promise<Native> {
  const { default: koffi } = await import('koffi');
  const [kernel, user, dwm, gdi, powr, pad] = ['kernel32', 'user32', 'dwmapi', 'gdi32', 'powrprof', 'xinput1_4'].map((n) => koffi.load(`${n}.dll`));
  // Handles are plain numbers here, and every structure is a buffer.
  const CreateJobObject = kernel.func('intptr_t __stdcall CreateJobObjectW(void *security, void *name)');
  const SetInformationJobObject = kernel.func('bool __stdcall SetInformationJobObject(intptr_t job, int kind, void *info, uint32_t size)');
  const QueryInformationJobObject = kernel.func('bool __stdcall QueryInformationJobObject(intptr_t job, int kind, void *info, uint32_t size, void *used)');
  const AssignProcessToJobObject = kernel.func('bool __stdcall AssignProcessToJobObject(intptr_t job, intptr_t process)');
  const OpenProcess = kernel.func('intptr_t __stdcall OpenProcess(uint32_t access, bool inherit, uint32_t pid)');
  const CloseHandle = kernel.func('bool __stdcall CloseHandle(intptr_t handle)');
  const GetCurrentProcess = kernel.func('intptr_t __stdcall GetCurrentProcess()');
  const GetProcessAffinityMask = kernel.func('bool __stdcall GetProcessAffinityMask(intptr_t process, void *mine, void *all)');
  const GetLastError = kernel.func('uint32_t __stdcall GetLastError()');
  const GetWindow = user.func('intptr_t __stdcall GetWindow(intptr_t window, uint32_t which)');
  const IsWindowVisible = user.func('bool __stdcall IsWindowVisible(intptr_t window)');
  const IsIconic = user.func('bool __stdcall IsIconic(intptr_t window)');
  const IsZoomed = user.func('bool __stdcall IsZoomed(intptr_t window)');
  const GetWindowLongPtr = user.func('intptr_t __stdcall GetWindowLongPtrW(intptr_t window, int index)');
  const GetWindowRect = user.func('bool __stdcall GetWindowRect(intptr_t window, void *rect)');
  const GetWindowThreadProcessId = user.func('uint32_t __stdcall GetWindowThreadProcessId(intptr_t window, void *pid)');
  const MonitorFromWindow = user.func('intptr_t __stdcall MonitorFromWindow(intptr_t window, uint32_t flags)');
  const GetMonitorInfo = user.func('bool __stdcall GetMonitorInfoW(intptr_t monitor, void *info)');
  const DwmGetWindowAttribute = dwm.func('int32_t __stdcall DwmGetWindowAttribute(intptr_t window, uint32_t attribute, void *value, uint32_t size)');
  const SetGpuPriority = gdi.func('int32_t __stdcall D3DKMTSetProcessSchedulingPriorityClass(intptr_t process, int priority)');
  const CallNtPowerInformation = powr.func('int32_t __stdcall CallNtPowerInformation(int level, void *input, uint32_t inputSize, void *output, uint32_t outputSize)');
  const XInputGetState = pad.func('uint32_t __stdcall XInputGetState(uint32_t user, void *state)');

  const job = CreateJobObject(null, null);
  if (!job) throw new Error(`Windows gave no job object: ${GetLastError()}`);
  const mine = Buffer.alloc(8), all = Buffer.alloc(8);
  if (!GetProcessAffinityMask(GetCurrentProcess(), mine, all)) throw new Error(`Windows did not name its processors: ${GetLastError()}`);
  const every = all.readBigUInt64LE();
  let set: Gear | null = null;

  /** Everything in the job that is still running. */
  const members = (): number[] => {
    const list = Buffer.alloc(8 + 8 * 1024);
    if (!QueryInformationJobObject(job, JOB_PROCESSES, list, list.length, null)) return [];
    return Array.from({ length: list.readUInt32LE(4) }, (_, i) => Number(list.readBigUInt64LE(8 + 8 * i)));
  };
  const withProcess = (pid: number, access: number, work: (process: number) => void) => {
    const p = OpenProcess(access, false, pid);
    if (!p) return; // It has ended already.
    try { work(p); } finally { CloseHandle(p); }
  };

  const rectOf = (b: Buffer, at = 0) => [0, 4, 8, 12].map((i) => b.readInt32LE(at + i));
  const pidOf = (w: number) => { const b = Buffer.alloc(4); GetWindowThreadProcessId(w, b); return b.readUInt32LE(); };

  return {
    limiter: {
      add: (pid) => withProcess(pid, MAY_JOIN, (p) => { AssignProcessToJobObject(job, p); }),
      apply: (gear) => {
        if (gear !== set) {
          // JOBOBJECT_BASIC_LIMIT_INFORMATION: the flags are at 16, the processors at 48.
          const b = Buffer.alloc(64);
          b.writeUInt32LE(LIMIT_AFFINITY, 16);
          b.writeBigUInt64LE(processors(every, gear), 48);
          if (!SetInformationJobObject(job, JOB_LIMITS, b, b.length)) throw new Error(`Windows refused the processors: ${GetLastError()}`);
          set = gear;
        }
        for (const pid of members()) {
          try { setPriority(pid, PRIORITY[gear]); } catch { /* It has ended already. */ }
          // 0 is idle, 2 is normal. Drivers need not follow it, so renders also rest between frames. See hydrogen_kit.py.
          withProcess(pid, MAY_CHANGE, (p) => { SetGpuPriority(p, gear === 'low' ? 0 : 2); });
        }
      },
    },
    covered: (window) => {
      const own = Number(window.readBigUInt64LE());
      const info = Buffer.alloc(40); // MONITORINFO: its size, the whole screen, the part without the taskbar, flags.
      info.writeUInt32LE(40);
      if (!GetMonitorInfo(MonitorFromWindow(own, 2), info)) return false;
      const [left, top, right, bottom] = rectOf(info, 4);
      const rect = Buffer.alloc(16), cloaked = Buffer.alloc(4);
      for (let w = Number(GetWindow(own, ABOVE)), n = 0; w && n < 1000; w = Number(GetWindow(w, ABOVE)), n++) {
        if (!IsWindowVisible(w) || IsIconic(w) || Number(GetWindowLongPtr(w, EX_STYLE)) & OVERLAY) continue;
        // A maximized window is not a fullscreen one, although it can be as large on a screen without a taskbar.
        if (IsZoomed(w) && Number(GetWindowLongPtr(w, STYLE)) & SIZE_BORDER) continue;
        if (!GetWindowRect(w, rect)) continue;
        const r = rectOf(rect);
        if (r[0] > left || r[1] > top || r[2] < right || r[3] < bottom) continue;
        if (DwmGetWindowAttribute(w, CLOAKED, cloaked, 4) === 0 && cloaked.readUInt32LE()) continue; // Windows keeps it, but does not show it.
        if (pidOf(w) !== process.pid) return true;
      }
      return false;
    },
    watching: () => { const b = Buffer.alloc(4); return CallNtPowerInformation(16, null, 0, b, 4) === 0 && (b.readUInt32LE() & 2) !== 0; },
    controllers: () => [0, 1, 2, 3].map((i) => { const b = Buffer.alloc(16); return XInputGetState(i, b) === 0 ? b.readUInt32LE() : '-'; }).join(),
  };
}
