import { execFileSync } from "node:child_process";

export interface WindowsProcessEntry {
    pid: number;
    parentPid: number;
    createdAt: string;
    commandLine?: string;
}

export const WINDOWS_PROCESS_TABLE_ARGV = [
    "powershell.exe",
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    "$ErrorActionPreference = 'Stop'; Get-CimInstance Win32_Process | Where-Object { $null -ne $_.CreationDate } | ForEach-Object { $row = '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, $_.CreationDate.ToFileTimeUtc(); if ($null -ne $_.CommandLine -and $_.CommandLine.Length -gt 0) { $row += ' ' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($_.CommandLine)) }; $row }",
];

const MAX_OUTPUT_LENGTH = 8 * 1024 * 1024;
const MAX_PID = 0xffffffff;

export function windowsFiletimeToEpochMs(value: string): number | undefined {
    if (!/^\d{1,19}$/.test(value)) return undefined;
    const ticks = BigInt(value);
    if (ticks > 9223372036854775807n) return undefined;
    const milliseconds = ticks / 10000n - 11644473600000n;
    const result = Number(milliseconds);
    return Number.isSafeInteger(result) ? result : undefined;
}

export function parseWindowsProcessTable(stdout: string): WindowsProcessEntry[] | undefined {
    if (stdout.length === 0 || stdout.length > MAX_OUTPUT_LENGTH) return undefined;
    const lines = stdout.trim().split(/\r?\n/);
    const entries: WindowsProcessEntry[] = [];
    const pids = new Set<number>();
    for (const line of lines) {
        const match = /^(\d{1,10}) (\d{1,10}) (\d{1,19})(?: ([A-Za-z0-9+/]+={0,2}))?$/.exec(line);
        if (match === null) return undefined;
        const pid = Number(match[1]);
        const parentPid = Number(match[2]);
        if (pid > MAX_PID || parentPid > MAX_PID || pids.has(pid)) return undefined;
        pids.add(pid);
        const entry: WindowsProcessEntry = { pid, parentPid, createdAt: match[3]! };
        if (match[4] !== undefined) {
            const bytes = Buffer.from(match[4], "base64");
            if (bytes.toString("base64") !== match[4]) return undefined;
            try {
                entry.commandLine = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
            } catch {
                return undefined;
            }
        }
        entries.push(entry);
    }
    return entries;
}

export function readWindowsProcessTable(
    platform: NodeJS.Platform = process.platform,
    run: (argv: string[]) => string = (argv) => execFileSync(argv[0]!, argv.slice(1), {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        maxBuffer: MAX_OUTPUT_LENGTH,
        timeout: 10_000,
        windowsHide: true,
    }),
): WindowsProcessEntry[] | undefined {
    if (platform !== "win32") return undefined;
    try {
        return parseWindowsProcessTable(run([...WINDOWS_PROCESS_TABLE_ARGV]));
    } catch {
        return undefined;
    }
}
