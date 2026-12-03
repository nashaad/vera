import type { WindowsProcessEntry } from "./windows-process-table.ts";

export interface WindowsProcessTraversal {
    readonly root: WindowsProcessEntry;
    readonly descendants: WindowsProcessEntry[];
    readonly unknown: number[];
}

export function traverseWindowsProcesses(pid: number, records: readonly WindowsProcessEntry[]): WindowsProcessTraversal | undefined {
    const root = records.find((record) => record.pid === pid);
    if (root?.createdAt === undefined) return undefined;
    const children = new Map<number, WindowsProcessEntry[]>();
    for (const record of records) {
        const siblings = children.get(record.parentPid);
        if (siblings === undefined) children.set(record.parentPid, [record]);
        else siblings.push(record);
    }
    const seen = new Set([pid]);
    const queue = [root];
    const descendants: WindowsProcessEntry[] = [];
    const unknown: number[] = [];
    for (let index = 0; index < queue.length; index++) {
        const parent = queue[index]!;
        for (const record of children.get(parent.pid) ?? []) {
            if (seen.has(record.pid)) continue;
            if (record.createdAt === undefined || parent.createdAt === undefined) {
                seen.add(record.pid);
                unknown.push(record.pid);
                continue;
            }
            if (BigInt(record.createdAt) === BigInt(parent.createdAt)) {
                seen.add(record.pid);
                unknown.push(record.pid);
                continue;
            }
            if (BigInt(record.createdAt) < BigInt(parent.createdAt)) continue;
            seen.add(record.pid);
            descendants.push(record);
            queue.push(record);
        }
    }
    for (let index = 0; index < unknown.length; index++) {
        for (const record of children.get(unknown[index]!) ?? []) {
            if (seen.has(record.pid)) continue;
            seen.add(record.pid);
            unknown.push(record.pid);
        }
    }
    return { root, descendants, unknown };
}
