// Whether a path is somewhere an Airlock VM of this home can write.
import { type BigIntStats, lstatSync, readdirSync, readFileSync, readlinkSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, parse, sep } from "node:path";

import { airlockStateDirectory } from "./state-paths.ts";

export interface Mount {
    // The folder itself, by device and inode. Absent when it no longer exists.
    readonly top: string | undefined;
    // The `.git` at the top of the folder, when the VM mounted it read-only.
    readonly heldGit: string | undefined;
    // Whether a checked start of the VM has written down what it holds.
    readonly recorded: boolean;
}

export type UnheldGit = "link" | "inside" | "no-record" | "not-held";

interface LendRecord {
    readonly host_path: string;
    readonly read_only: boolean;
}

const MAX_LINKS = 40;

/** Every folder a VM of this home mounts for writing. Throws when a record cannot be read. */
export function writableMounts(): Mount[] {
    const state = airlockStateDirectory();
    return instanceNames(state).flatMap((name) => mountsOf(join(state, name)));
}

function instanceNames(state: string): string[] {
    let entries: string[];
    try {
        entries = readdirSync(state);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw error;
    }
    return entries.filter((entry) => /^airlock-[0-9a-f]+\.config\.json$/.test(entry))
        .map((entry) => entry.slice(0, -".config.json".length));
}

// The records are written by src/airlock/manager.ts and `vera-airlock serve`.
function mountsOf(instance: string): Mount[] {
    const config = readRecord(`${instance}.config.json`) as { workspace: string };
    const lends = (readRecord(`${instance}.lends.json`, []) ?? []) as LendRecord[];
    const record = readRecord(`${instance}.protected.json`, null) as string[] | null;
    const held = new Set(record ?? []);
    const folders = [config.workspace, ...lends.filter((lend) => !lend.read_only).map((lend) => lend.host_path)];
    return folders.map((folder) => {
        const git = identity(join(folder, ".git"));
        return { top: identity(folder), heldGit: git !== undefined && held.has(git) ? git : undefined, recorded: record !== null };
    });
}

function readRecord(path: string, missing?: unknown): unknown {
    try {
        return JSON.parse(readFileSync(path, "utf8"));
    } catch (error) {
        if (missing !== undefined && (error as NodeJS.ErrnoException).code === "ENOENT") return missing;
        throw error;
    }
}

/** Why the VM can write `workTree/.git`, for a `.git` it can write. */
export function whyGitIsWritable(workTree: string, mounts: readonly Mount[]): UnheldGit {
    const dotGit = join(workTree, ".git");
    if (linkStat(dotGit)?.isSymbolicLink()) return "link";
    const top = identity(workTree);
    const own = mounts.filter((mount) => mount.top === top);
    // Another machine's folder around this one stays writable whatever this one holds.
    const around = mounts.filter((mount) => mount.top !== top);
    if (own.length === 0 || vmCanWrite(dotGit, around)) return "inside";
    return own.every((mount) => mount.recorded) ? "not-held" : "no-record";
}

// Follows the path one name at a time: a link the VM can replace counts, wherever it points today.
export function vmCanWrite(path: string, mounts: readonly Mount[]): boolean {
    // Not normalized: ".." applies after the link before it is followed.
    const absolute = isAbsolute(path) ? path : `${process.cwd()}${sep}${path}`;
    let current = parse(absolute).root;
    const names = absolute.slice(current.length).split(sep);
    let links = 0;
    while (names.length > 0) {
        const name = names.shift()!;
        if (name === "" || name === ".") continue;
        if (name === "..") {
            current = dirname(current);
            continue;
        }
        const next = join(current, name);
        const found = linkStat(next);
        // A missing name can be created wherever its folder is writable.
        if (found === undefined) return isInWritableMount(current, mounts);
        if (!found.isSymbolicLink()) {
            current = next;
            continue;
        }
        if (++links > MAX_LINKS || isInWritableMount(current, mounts)) return true;
        const target = readlinkSync(next);
        const top = parse(target).root;
        if (top !== "") current = top;
        names.unshift(...target.slice(top.length).split(sep));
    }
    return isInWritableMount(current, mounts);
}

// Compares files, not names, so letter case does not matter.
function isInWritableMount(path: string, mounts: readonly Mount[]): boolean {
    const chain: (string | undefined)[] = [identity(path)];
    for (let current = path; dirname(current) !== current; current = dirname(current)) {
        chain.push(identity(dirname(current)));
    }
    return mounts.some((mount) => {
        const found = chain.find((here) => here !== undefined && (here === mount.top || here === mount.heldGit));
        return found !== undefined && found === mount.top;
    });
}

function linkStat(path: string): BigIntStats | undefined {
    try {
        return lstatSync(path, { bigint: true });
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ENOTDIR") return undefined;
        throw error;
    }
}

function identity(path: string): string | undefined {
    try {
        const found = statSync(path, { bigint: true });
        return `${found.dev}:${found.ino}`;
    } catch {
        return undefined;
    }
}
