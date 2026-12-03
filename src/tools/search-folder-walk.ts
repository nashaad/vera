import { readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";

import { resolveSearchLink, samePath, searchPathIsSkipped, type SearchSkips } from "./search-folders.ts";

interface GlobSegments {
    pattern: string;
    parts: string[];
    matchers: Bun.Glob[];
    trailingSlash: boolean;
}

interface PendingDirectory {
    path: string;
    physical: string;
    states: number[];
    parent?: PendingDirectory;
    viaLink?: string;
}

export function listPatternDescends(pattern: string): boolean {
    const { parts, trailingSlash } = globSegments(pattern);
    return parts.length > 1 || (!trailingSlash && parts[0] === "**");
}

export async function* walkWithSearchSkips(
    root: string,
    pattern: string,
    hidden: boolean,
    skips: SearchSkips,
    signal: AbortSignal,
    onSkippedLink: (path: string) => void = () => {},
    onUnreadableDirectory: () => void = () => {},
): AsyncGenerator<string> {
    const glob = globSegments(pattern);
    const matcher = new Bun.Glob(glob.pattern);
    const directoryOnly = glob.trailingSlash && glob.parts.at(-2) !== "**";
    const directories: PendingDirectory[] = [{ path: root, physical: root, states: closeStates(glob, [0]) }];
    while (directories.length > 0 && !signal.aborted) {
        const directory = directories.pop()!;
        let entries;
        try {
            entries = await readdir(directory.physical, { withFileTypes: true });
        } catch (error) {
            if (directory.parent === undefined || !isPermissionDenied(error)) throw error;
            onUnreadableDirectory();
            continue;
        }
        for (const dirent of entries) {
            if (signal.aborted) return;
            const entry = join(directory.path, dirent.name);
            if (skips.paths.some((path) => samePath(entry, path))) continue;
            const states = advanceStates(glob, directory.states, dirent.name, hidden);
            if (states.length === 0) continue;
            const physical = join(directory.physical, dirent.name);
            if (dirent.isDirectory() && skips.linkTargets && searchPathIsSkipped(physical, skips.linkTargets)) {
                onSkippedLink(physical);
                continue;
            }
            if (states.includes(glob.parts.length) && (!directoryOnly || dirent.isDirectory())) {
                const name = relative(root, entry).split(sep).join("/");
                if (matcher.match(name) || (glob.trailingSlash && matcher.match(`${name}/`))) yield entry;
            }
            if (dirent.isDirectory() && states.some((state) => state < glob.parts.length)) {
                directories.push({ path: entry, physical, states, parent: directory });
            } else if (dirent.isSymbolicLink() && skips.linkTargets) {
                const linkedStates = explicitLinkStates(glob, directory.states, dirent.name);
                const terminal = directoryOnly && linkedStates.includes(glob.parts.length);
                const descend = linkedStates.some((state) => state < glob.parts.length) && !repeatsLink(directory, physical);
                if (!terminal && !descend) continue;
                const target = await resolveSearchLink(physical, skips.linkTargets);
                if (target.kind === "covered") {
                    onSkippedLink(physical);
                } else if (target.kind === "folder") {
                    if (terminal) {
                        const name = relative(root, entry).split(sep).join("/");
                        if (matcher.match(`${name}/`)) yield entry;
                    }
                    if (descend && !repeatsDirectory(directory, target.path, linkedStates)) {
                        directories.push({ path: entry, physical: target.path, states: linkedStates, parent: directory, viaLink: physical });
                    }
                }
            }
        }
    }
}

export function isPermissionDenied(error: unknown): boolean {
    return typeof error === "object" && error !== null && "code" in error
        && (error.code === "EACCES" || error.code === "EPERM");
}

function globSegments(pattern: string): GlobSegments {
    const normalized = pattern.replace(/^(?:\.\/)+/, "").replace(/\/+/g, "/");
    const trailingSlash = normalized.endsWith("/");
    const parts = normalized.split("/");
    if (trailingSlash) parts.pop();
    return { pattern: normalized, parts, matchers: parts.map((part) => new Bun.Glob(part)), trailingSlash };
}

function isGlobstar(glob: GlobSegments, state: number): boolean {
    // Bun treats a final `**/` as one directory level.
    return glob.parts[state] === "**" && (!glob.trailingSlash || state < glob.parts.length - 1);
}

function closeStates(glob: GlobSegments, states: readonly number[]): number[] {
    const closed = new Set(states);
    for (const state of closed) {
        if (isGlobstar(glob, state)) closed.add(state + 1);
    }
    return [...closed];
}

function advanceStates(glob: GlobSegments, states: readonly number[], name: string, hidden: boolean): number[] {
    const next: number[] = [];
    for (const state of states) {
        const part = glob.parts[state];
        if (part === undefined || (!hidden && name.startsWith(".") && !part.startsWith("."))) continue;
        if (isGlobstar(glob, state)) next.push(state);
        else if (glob.matchers[state]!.match(name)) next.push(state + 1);
    }
    return closeStates(glob, next);
}

function explicitLinkStates(glob: GlobSegments, states: readonly number[], name: string): number[] {
    if (/[\\*?\[\]{}]/.test(name)) return [];
    const next = states.filter((state) => glob.parts[state] === name && glob.parts[state - 1] !== "**")
        .map((state) => state + 1);
    return closeStates(glob, next);
}

function repeatsLink(directory: PendingDirectory, physical: string): boolean {
    for (let parent: PendingDirectory | undefined = directory; parent !== undefined; parent = parent.parent) {
        if (parent.viaLink !== undefined && samePath(parent.viaLink, physical)) return true;
    }
    return false;
}

function repeatsDirectory(directory: PendingDirectory, physical: string, states: readonly number[]): boolean {
    for (let parent: PendingDirectory | undefined = directory; parent !== undefined; parent = parent.parent) {
        if (samePath(parent.physical, physical) && parent.states.length === states.length
            && parent.states.every((state) => states.includes(state))) return true;
    }
    return false;
}
