import { execFile } from "node:child_process";
import { listWindowsProcesses, snapshotWindowsDescendants, type WindowsProcessEntry, type WindowsProcessLister } from "./windows-descendants.ts";

export const WINDOWS_PROCESS_LIST_TIMEOUT_MS = 5000;

export type WindowsStopRunner = (command: string, args: readonly string[]) => Promise<void>;

export function usesWindowsTaskStop(platform: NodeJS.Platform = process.platform): boolean {
    return platform === "win32";
}

export interface WindowsStopOptions {
    readonly pid: number | undefined;
    readonly list?: WindowsProcessLister;
    readonly alive: () => boolean;
    readonly endInput: () => void;
    readonly killChild: () => boolean;
    readonly graceMs: number;
    readonly log: (message: string) => void;
    readonly run?: WindowsStopRunner;
}

const runPowerShell: WindowsStopRunner = async (command, args) => {
    await new Promise<void>((resolve, reject) => {
        execFile(command, [...args], { windowsHide: true, timeout: 5000 }, (error) => error ? reject(error) : resolve());
    });
};

const MAX_WINDOWS_STOP_SCRIPT_CHARS = 30000;

export interface WindowsDescendantKillCommand {
    readonly args: string[];
    readonly included: number;
    readonly omitted: number;
}

export function windowsDescendantKillArgs(records: readonly WindowsProcessEntry[]): WindowsDescendantKillCommand {
    const prefix = "$failed=$false; foreach ($pair in '";
    const suffix = "'.Split(';')) { $parts=$pair.Split(','); $p=$null; try { $p=Get-Process -Id ([int]$parts[0]) -ErrorAction Stop; $handle=$p.Handle; $t=$p.StartTime.ToFileTimeUtc(); $c=[long]$parts[1]; if (($t - ($t % 10)) -eq ($c - ($c % 10))) { $p.Kill() } } catch { Write-Error $_; $failed=$true } finally { if ($null -ne $p) { $p.Dispose() } } }; if ($failed) { exit 1 }";
    const pairs: string[] = [];
    let length = prefix.length + suffix.length;
    let omitted = 0;
    for (const record of records) {
        if (!Number.isSafeInteger(record.pid) || record.pid <= 0 || record.pid > 2147483647 || record.createdAt === undefined || !/^[0-9]{1,19}$/.test(record.createdAt) || BigInt(record.createdAt) > 9223372036854775807n) {
            omitted++;
            continue;
        }
        const pair = `${record.pid},${record.createdAt}`;
        const added = pair.length + (pairs.length === 0 ? 0 : 1);
        if (length + added > MAX_WINDOWS_STOP_SCRIPT_CHARS) {
            omitted++;
            continue;
        }
        pairs.push(pair);
        length += added;
    }
    return {
        args: ["-NoProfile", "-NonInteractive", "-Command", `${prefix}${pairs.join(";")}${suffix}`],
        included: pairs.length,
        omitted,
    };
}

export function stopWindowsTask(options: WindowsStopOptions): () => void {
    let rootCreatedAt: string | undefined;
    const snapshot = async (): Promise<WindowsProcessEntry[]> => {
        if (options.pid === undefined) {
            options.log("Windows task descendant listing is unavailable");
            return [];
        }
        try {
            let timeout: ReturnType<typeof setTimeout> | undefined;
            try {
                const records = await Promise.race([
                    snapshotWindowsDescendants(options.pid, options.list ?? listWindowsProcesses),
                    new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error("process table timed out")), WINDOWS_PROCESS_LIST_TIMEOUT_MS); }),
                ]);
                if (!options.alive()) throw new Error("task exited before process table resolved");
                if (records === undefined || records.root.createdAt === undefined) throw new Error("process table unavailable or root identity missing");
                if (rootCreatedAt !== undefined && BigInt(rootCreatedAt) !== BigInt(records.root.createdAt)) {
                    throw new Error("process table root identity changed");
                }
                rootCreatedAt ??= records.root.createdAt;
                return records.descendants;
            } finally {
                clearTimeout(timeout);
            }
        } catch (error) {
            options.log(`Windows task descendant listing failed: ${String(error)}`);
            return [];
        }
    };
    const first = snapshot();
    options.endInput();
    let finished = false;
    const finish = (graceEnded: boolean): void => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        const alive = graceEnded && options.alive();
        const second = alive ? snapshot() : Promise.resolve([]);
        void (async () => {
            const later = await second;
            if (alive && options.alive()) {
                try {
                    if (!options.killChild()) options.log("Windows task termination failed");
                } catch (error) {
                    options.log(`Windows task termination failed: ${String(error)}`);
                }
            }
            const records = [...await first, ...later];
            const unique = [...new Map(records.map((record) => [`${record.pid}:${record.createdAt}`, record])).values()];
            const command = windowsDescendantKillArgs(unique);
            if (command.omitted > 0) options.log(`Windows descendant termination skipped ${command.omitted} invalid or oversized records`);
            if (command.included === 0) return;
            try {
                await (options.run ?? runPowerShell)("powershell.exe", command.args);
            } catch (error) {
                options.log(`Windows descendant termination failed: ${String(error)}`);
            }
        })();
    };
    const timer = setTimeout(() => finish(true), options.graceMs);
    timer.unref();
    if (!options.alive()) finish(false);
    return () => finish(false);
}
