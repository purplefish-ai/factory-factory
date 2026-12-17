import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { win32 } from 'node:path';
import { windowsSystemRoot } from './env';

// Use the system PowerShell with no profile. A missing tool, unreadable OS
// metadata or an exiting process cannot prove either PID reuse or a reboot.
function readWindowsTime(expression: string): string | undefined {
  const root = windowsSystemRoot();
  if (!root || !win32.isAbsolute(root)) {
    return undefined;
  }
  const powershell = win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0');
  try {
    const output = execFileSync(
      win32.join(powershell, 'powershell.exe'),
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `$ErrorActionPreference = 'Stop'
       $machine = (Get-ItemProperty -LiteralPath 'HKLM:\\SOFTWARE\\Microsoft\\Cryptography').MachineGuid
       $ticks = (${expression}).ToUniversalTime().Ticks
       Write-Output "$($machine):$ticks"`,
      ],
      {
        encoding: 'utf8',
        timeout: 5000,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: { SystemRoot: root, windir: root, PSModulePath: win32.join(powershell, 'Modules') },
      }
    ).trim();
    const match = /^([0-9a-f-]{36}):([1-9]\d{17})$/i.exec(output);
    if (match?.[1]) {
      const host = createHash('sha256').update(match[1].toLowerCase()).digest('hex');
      return `win32:${host}:${match[2]}`;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function windowsProcessIdentity(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    return undefined;
  }
  return readWindowsTime(`(Get-Process -Id ${pid}).StartTime`);
}

export function windowsBootIdentity() {
  return readWindowsTime('(Get-CimInstance -ClassName Win32_OperatingSystem).LastBootUpTime');
}

// UTC ticks are fixed-width decimal strings. Never compare different machines,
// legacy PID-only markers or incomplete registrations as if they proved exit.
export function laterWindowsTime(previous: string, observed: string | undefined): boolean {
  const pattern = /^win32:([0-9a-f]{64}):[1-9]\d{17}$/;
  const host = pattern.exec(previous)?.[1];
  return !!host && !!observed && pattern.exec(observed)?.[1] === host && observed > previous;
}
