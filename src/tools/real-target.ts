import { lstat, readlink } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";

import { namesNetworkShare } from "./windows-paths.ts";

const MAX_SYMLINKS = 40;

// Walks the path the way the kernel opens it. `realpath` is not used because
// it settles `..` before following links, so `link/..` would stay put.
export async function resolveRealTarget(
    requestedPath: string,
): Promise<string | undefined> {
    if (!isAbsolute(requestedPath) || namesNetworkShare(requestedPath)) {
        return undefined;
    }
    const pending = requestedPath.split(sep).reverse();
    let current: string = sep;
    let links = 0;
    while (pending.length > 0) {
        const part = pending.pop()!;
        if (part === "" || part === ".") {
            continue;
        }
        if (part === "..") {
            current = dirname(current);
            continue;
        }
        const next = join(current, part);
        const kind = await entryKind(next);
        if (kind === "error") {
            return undefined;
        }
        if (kind === "missing") {
            const rest = pending.reverse();
            // Once a folder is missing, a `..` after it could climb back
            // into a link, so the rest cannot be read as plain names.
            return rest.includes("..") ? undefined : resolve(next, ...rest);
        }
        if (kind === "symlink") {
            links += 1;
            const target = links > MAX_SYMLINKS
                ? undefined
                : await readLinkTarget(next);
            if (target === undefined) {
                return undefined;
            }
            pending.push(...target.split(sep).reverse());
            if (isAbsolute(target)) {
                current = sep;
            }
            continue;
        }
        current = next;
    }
    return current;
}

// How many paths are looked up at once.
const LOOKUPS_AT_ONCE = 32;

type FolderLookups = Map<string, Promise<string | undefined>>;

export async function resolveRealTargets(
    requestedPaths: readonly string[],
): Promise<ReadonlyMap<string, string>> {
    const requested = [...new Set(requestedPaths)];
    const folders: FolderLookups = new Map();
    const resolved = new Map<string, string>();
    for (let start = 0; start < requested.length; start += LOOKUPS_AT_ONCE) {
        await Promise.all(
            requested.slice(start, start + LOOKUPS_AT_ONCE).map(async (path) => {
                const real = await resolveInFolder(path, folders);
                if (real !== undefined) {
                    resolved.set(path, real);
                }
            }),
        );
    }
    return resolved;
}

// Gives what `resolveRealTarget` gives, walking each folder only once for all
// the paths in it. Anything but a plain name in a resolved folder is walked whole.
async function resolveInFolder(path: string, folders: FolderLookups): Promise<string | undefined> {
    const cut = path.lastIndexOf(sep);
    const folder = path.slice(0, cut) || sep;
    const name = path.slice(cut + 1);
    if (!isAbsolute(path) || namesNetworkShare(path) || ["", ".", ".."].includes(name)) {
        return await resolveRealTarget(path);
    }
    let lookup = folders.get(folder);
    if (lookup === undefined) {
        lookup = resolveRealTarget(folder);
        folders.set(folder, lookup);
    }
    const realFolder = await lookup;
    if (realFolder === undefined) {
        return await resolveRealTarget(path);
    }
    const next = join(realFolder, name);
    const kind = await entryKind(next);
    if (kind === "symlink") {
        return await resolveRealTarget(path);
    }
    return kind === "error" ? undefined : next;
}

async function entryKind(
    path: string,
): Promise<"symlink" | "entry" | "missing" | "error"> {
    try {
        const stats = await lstat(path);
        return stats.isSymbolicLink() ? "symlink" : "entry";
    } catch (error) {
        return isMissingPathError(error) ? "missing" : "error";
    }
}

async function readLinkTarget(path: string): Promise<string | undefined> {
    try {
        return await readlink(path);
    } catch {
        return undefined;
    }
}

function isMissingPathError(value: unknown): boolean {
    return value instanceof Error
        && "code" in value
        && value.code === "ENOENT";
}
