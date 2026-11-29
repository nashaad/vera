import { spawn } from "node:child_process";
import { WINDOWS_PROCESS_TABLE_ARGV, parseWindowsProcessTable, type WindowsProcessEntry } from "../../../../src/windows-process-table.ts";

export type { WindowsProcessEntry } from "../../../../src/windows-process-table.ts";
export type WindowsProcessLister = () => Promise<readonly WindowsProcessEntry[] | undefined>;

export type WindowsTableRunner = (argv: readonly string[]) => Promise<string>;

const runWindowsTable: WindowsTableRunner = async (argv) => await new Promise((resolve, reject) => {
    const child = spawn(argv[0]!, argv.slice(1), {
        windowsHide: true, stdio: ["ignore", "pipe", "ignore"], shell: false,
    });
    let output = "";
    let failed = false;
    const timer = setTimeout(() => { failed = true; child.kill(); }, 10000);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
        if (failed) return;
        if (output.length + chunk.length > 8 * 1024 * 1024) { failed = true; child.kill(); return; }
        output += chunk;
    });
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.on("close", (code) => {
        clearTimeout(timer);
        if (failed || code !== 0) return reject(new Error("process table command failed"));
        resolve(output);
    });
});

export async function listWindowsProcesses(run: WindowsTableRunner = runWindowsTable): Promise<readonly WindowsProcessEntry[] | undefined> {
    return parseWindowsProcessTable(await run(WINDOWS_PROCESS_TABLE_ARGV));
}

export interface WindowsDescendantSnapshot {
    readonly root: WindowsProcessEntry;
    readonly descendants: WindowsProcessEntry[];
}

export async function snapshotWindowsDescendants(pid: number, list: WindowsProcessLister): Promise<WindowsDescendantSnapshot | undefined> {
    const records = await list();
    const root = records?.find((record) => record.pid === pid);
    if (records === undefined || root === undefined || root.createdAt === undefined) return undefined;
    const children = new Map<number, WindowsProcessEntry[]>();
    for (const record of records) {
        const siblings = children.get(record.parentPid);
        if (siblings === undefined) children.set(record.parentPid, [record]);
        else siblings.push(record);
    }
    const seen = new Set([pid]);
    const queue = [root];
    const descendants: WindowsProcessEntry[] = [];
    for (let index = 0; index < queue.length; index++) {
        const parent = queue[index]!;
        for (const record of children.get(parent.pid) ?? []) {
            if (seen.has(record.pid) || record.createdAt === undefined || parent.createdAt === undefined || BigInt(record.createdAt) < BigInt(parent.createdAt)) continue;
            seen.add(record.pid);
            descendants.push(record);
            queue.push(record);
        }
    }
    return { root, descendants };
}
