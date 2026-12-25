import { spawn, type ChildProcess } from 'node:child_process';

/** A program that asks Windows to stay awake until it is ended. */
export function ask(flags: string): Promise<ChildProcess> {
  const child = spawn('powershell.exe', ['-NoProfile', '-Command', `Add-Type -Namespace Test -Name Hold -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);'
[void][Test.Hold]::SetThreadExecutionState([Convert]::ToUInt32('${flags}', 16)); 'holding'; [void][Console]::In.ReadLine()`],
  { stdio: ['pipe', 'pipe', 'inherit'], env: Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toLowerCase() !== 'psmodulepath')) });
  return new Promise((resolve, reject) => {
    child.on('error', reject).on('close', () => reject(new Error('It ended too early.')));
    child.stdout!.on('data', (d) => { if (String(d).includes('holding')) resolve(child); });
  });
}
export const gone = (child: ChildProcess) => new Promise<void>((resolve) => { child.once('close', () => resolve()); child.stdin!.end('\n'); });
