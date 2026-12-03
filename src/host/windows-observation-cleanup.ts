import { stopWindowsProcessAsync } from "../windows-process.ts";
import { readWindowsProcessTableAsync, type WindowsProcessEntry } from "../windows-process-table.ts";
import { traverseWindowsProcesses } from "../windows-process-traversal.ts";
import type { ProcessObservation } from "../store/process-observations.ts";

const LIMIT = 1024;
const TIMEOUT_MS = 2_000;

export interface WindowsCleanupOptions {
    readonly read?: (timeoutMs: number) => Promise<WindowsProcessEntry[] | undefined>;
    readonly stop?: (pid: number) => Promise<string | undefined>;
    readonly now?: () => number;
    readonly sleep?: (ms: number) => Promise<void>;
    readonly bounded?: <T>(operation: () => Promise<T>, ms: number) => Promise<T | undefined>;
}

async function bounded<T>(operation: () => Promise<T>, ms: number): Promise<T | undefined> {
    if (ms <= 0) return undefined;
    let timer: number | undefined;
    try {
        return await Promise.race([
            Promise.resolve().then(operation).catch(() => undefined),
            new Promise<undefined>((resolve) => { timer = setTimeout(resolve, ms) as unknown as number; }),
        ]);
    } finally {
        if (timer !== undefined) clearTimeout(timer);
    }
}

export async function cleanupWindowsObservation(observation: ProcessObservation, options: WindowsCleanupOptions = {}): Promise<number[] | undefined> {
    const read = options.read ?? ((timeoutMs: number) => readWindowsProcessTableAsync(process.platform, undefined, timeoutMs));
    const stop = options.stop ?? stopWindowsProcessAsync;
    const limitTime = options.bounded ?? bounded;
    const now = options.now ?? Date.now;
    const sleep = options.sleep ?? ((ms: number) => Bun.sleep(ms));
    const warnings = new Set<number>();
    const warn = (pid: number) => {
        if (warnings.has(pid)) return;
        if (warnings.size < LIMIT) warnings.add(pid);
        else if (pid === observation.pid) {
            warnings.delete(warnings.values().next().value!);
            warnings.add(pid);
        }
    };
    const result = () => warnings.size === 0 ? undefined : [...warnings];
    const table = await limitTime(() => read(TIMEOUT_MS), TIMEOUT_MS);
    if (table === undefined) { warn(observation.pid); return result(); }
    const root = table.find((entry) => entry.pid === observation.pid);
    const direct = table.filter((entry) => entry.parentPid === observation.pid && entry.pid !== observation.pid);
    if (observation.windowsCreatedAt === undefined || (root !== undefined && root.createdAt === undefined)) {
        warn(observation.pid);
        for (const entry of direct) warn(entry.pid);
        return result();
    }
    const roots: WindowsProcessEntry[] = [];
    if (root?.createdAt === observation.windowsCreatedAt) {
        roots.push(root);
    } else {
        const start = BigInt(observation.windowsCreatedAt);
        const holder = root?.createdAt === undefined ? undefined : BigInt(root.createdAt);
        if (holder !== undefined && holder < start) {
            for (const entry of direct) warn(entry.pid);
            return result();
        }
        const uncertain: number[] = [];
        for (const entry of direct) {
            if (entry.createdAt === undefined) { uncertain.push(entry.pid); continue; }
            const created = BigInt(entry.createdAt);
            if (created === start || (holder !== undefined && created === holder)) { uncertain.push(entry.pid); continue; }
            if (created > start && (holder === undefined || created < holder)) roots.push(entry);
        }
        const seen = new Set<number>([observation.pid]);
        for (let index = 0; index < uncertain.length; index++) {
            const pid = uncertain[index]!;
            if (seen.has(pid)) continue;
            seen.add(pid);
            warn(pid);
            for (const entry of table) if (entry.parentPid === pid && !seen.has(entry.pid)) uncertain.push(entry.pid);
        }
    }
    const candidates: WindowsProcessEntry[] = [];
    for (const entry of roots) {
        const tree = traverseWindowsProcesses(entry.pid, table);
        if (tree === undefined) { warn(entry.pid); continue; }
        for (const pid of tree.unknown) warn(pid);
        candidates.push(...tree.descendants.reverse(), tree.root);
    }
    if (candidates.length > LIMIT) {
        for (const entry of candidates) warn(entry.pid);
        return result();
    }
    for (const candidate of candidates) {
        const current = await limitTime(() => read(TIMEOUT_MS), TIMEOUT_MS);
        if (current === undefined) { warn(candidate.pid); continue; }
        const match = current.find((entry) => entry.pid === candidate.pid);
        if (match === undefined) continue;
        if (match.createdAt === undefined) { warn(candidate.pid); continue; }
        if (match.createdAt !== candidate.createdAt) {
            if (candidate.pid !== observation.pid) warn(candidate.pid);
            continue;
        }
        const stopped = await limitTime(async () => ({ error: await stop(candidate.pid) }), TIMEOUT_MS);
        if (stopped === undefined || stopped.error !== undefined) warn(candidate.pid);
    }
    const deadline = now() + TIMEOUT_MS;
    let alive = candidates;
    while (now() < deadline) {
        const remaining = deadline - now();
        const current = await limitTime(() => read(remaining), remaining);
        if (current === undefined) { for (const entry of candidates) warn(entry.pid); return result(); }
        for (const candidate of candidates) {
            if (current.some((entry) => entry.pid === candidate.pid && entry.createdAt === undefined)) warn(candidate.pid);
        }
        alive = candidates.filter((candidate) => current.some((entry) => entry.pid === candidate.pid && entry.createdAt === candidate.createdAt));
        if (alive.length === 0) return result();
        if (now() >= deadline) { for (const entry of alive) warn(entry.pid); return result(); }
        await limitTime(() => sleep(Math.min(25, deadline - now())), deadline - now());
    }
    for (const entry of alive) warn(entry.pid);
    return result();
}
