import { lstat, readlink } from "node:fs/promises";
import { basename, dirname, join, parse, resolve, sep } from "node:path";

import { effectiveSearchSkipFolders } from "../search-config.ts";

export const SKIPPED_FOLDERS_NOTICE = "Some folders were skipped. Set search.skip_folders in config.json to change this, or name a folder's path to search it.";
export const INVALID_SKIPPED_FOLDERS_NOTICE = "Some folders were skipped. search.skip_folders in config.json is invalid, so the default list applies. Fix the setting or name a folder's path to search it.";

export function searchFoldersFromOptions(options: Readonly<Record<string, unknown>>): readonly string[] | undefined {
    const folders = options.searchSkipFolders;
    return Array.isArray(folders) && folders.every((folder) => typeof folder === "string")
        ? folders
        : undefined;
}

export interface SearchSkips {
    readonly paths: readonly string[];
    readonly linkTargets?: readonly string[];
}

export type SearchSkipsResult =
    | { readonly kind: "resolved"; readonly skips: SearchSkips }
    | { readonly kind: "aborted" }
    | { readonly kind: "timeout" };

export async function waitForSearchSkips(
    root: string,
    configured: readonly string[] | undefined,
    signal: AbortSignal,
    timeoutMs?: number,
    includeLinkTargets = false,
): Promise<SearchSkipsResult> {
    let onAbort!: () => void;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const interrupted = new Promise<SearchSkipsResult>((finish) => {
        onAbort = () => finish({ kind: "aborted" });
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();
        if (timeoutMs !== undefined) timer = setTimeout(() => finish({ kind: "timeout" }), timeoutMs);
    });
    try {
        return await Promise.race([
            findSearchSkips(root, configured, includeLinkTargets).then((skips): SearchSkipsResult => ({ kind: "resolved", skips })),
            interrupted,
        ]);
    } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
    }
}

async function findSearchSkips(root: string, configured: readonly string[] | undefined, includeLinkTargets: boolean): Promise<SearchSkips> {
    const folders = effectiveSearchSkipFolders(configured);
    const paths = new Set<string>();
    const linkTargets = new Set<string>();
    const alreadySkipped = (path: string): boolean => searchPathIsSkipped(path, [...paths, ...linkTargets]);
    const candidates = folders.map((folder) => resolve(folder)).sort((left, right) => left.length - right.length);
    for (const candidate of candidates) {
        if (alreadySkipped(candidate)) continue;
        const parent = await resolveFolderWithoutOpening(dirname(candidate), alreadySkipped);
        if (parent.kind === "missing" || parent.kind === "covered") continue;
        const lexical = join(parent.path, basename(candidate));
        const physical = parent.kind === "uncertain"
            ? { kind: "uncertain" as const, path: lexical }
            : await resolveFolderWithoutOpening(lexical, alreadySkipped);
        if (physical.kind === "missing" || physical.kind === "covered") continue;
        const knownPaths = [candidate, lexical, physical.path];
        for (const path of plannedSearchSkipPaths(root, knownPaths)) paths.add(path);
        if (includeLinkTargets) {
            for (const path of applicableSearchSkipPaths(root, knownPaths, process.platform)) linkTargets.add(path);
        }
    }
    return includeLinkTargets ? { paths: [...paths], linkTargets: [...linkTargets] } : { paths: [...paths] };
}

export function plannedSearchSkipPaths(root: string, knownPaths: readonly string[], platform: NodeJS.Platform = process.platform): string[] {
    const ignoreCase = platform === "darwin" || platform === "win32";
    return applicableSearchSkipPaths(root, knownPaths, platform).filter((path) => isBelow(path, root, ignoreCase));
}

function applicableSearchSkipPaths(root: string, knownPaths: readonly string[], platform: NodeJS.Platform): string[] {
    const dataRoot = "/System/Volumes/Data";
    const paths = new Set<string>();
    for (const known of knownPaths) {
        const path = resolve(known);
        paths.add(path);
        if (platform === "darwin") {
            if (samePath(path, dataRoot, true)) {
                paths.add("/");
            } else if (isBelow(path, dataRoot, true)) {
                paths.add(path.slice(dataRoot.length));
            } else {
                paths.add(join(dataRoot, path));
            }
        }
    }
    const ignoreCase = platform === "darwin" || platform === "win32";
    if ([...paths].some((path) => samePath(root, path, ignoreCase) || isBelow(root, path, ignoreCase))) return [];
    return [...paths];
}

export function searchPathIsSkipped(path: string, skips: readonly string[]): boolean {
    return skips.some((skip) => samePath(path, skip) || isBelow(path, skip));
}

export async function resolveSearchLink(path: string, skips: readonly string[]): Promise<FolderResolution> {
    return resolveFolderWithoutOpening(path, (part) => searchPathIsSkipped(part, skips));
}

type FolderResolution =
    | { readonly kind: "folder"; readonly path: string }
    | { readonly kind: "uncertain"; readonly path: string }
    | { readonly kind: "missing" }
    | { readonly kind: "covered" };

async function resolveFolderWithoutOpening(path: string, alreadySkipped: (path: string) => boolean): Promise<FolderResolution> {
    let pending = resolve(path);
    let hops = 0;
    for (;;) {
        let current = parse(pending).root;
        const parts = pending.slice(current.length).split(sep).filter(Boolean);
        let restarted = false;
        for (let index = 0; index < parts.length; index += 1) {
            const next = join(current, parts[index]!);
            if (alreadySkipped(next)) return { kind: "covered" };
            try {
                const info = await lstat(next);
                if (info.isSymbolicLink()) {
                    if (++hops > 40) return { kind: "uncertain", path: pending };
                    pending = resolve(current, await readlink(next), ...parts.slice(index + 1));
                    restarted = true;
                    break;
                }
                if (!info.isDirectory()) return { kind: "missing" };
                current = next;
            } catch (error) {
                if (isMissingPath(error)) return { kind: "missing" };
                return { kind: "uncertain", path: pending };
            }
        }
        if (!restarted) return { kind: "folder", path: current };
    }
}

function isMissingPath(error: unknown): boolean {
    if (!(error instanceof Error) || !("code" in error)) return false;
    return error.code === "ENOENT" || error.code === "ENOTDIR";
}

function comparisonPath(path: string, ignoreCase: boolean): string {
    const normalized = resolve(path);
    return ignoreCase ? normalized.toLowerCase() : normalized;
}

export function samePath(left: string, right: string, ignoreCase = process.platform === "darwin" || process.platform === "win32"): boolean {
    return comparisonPath(left, ignoreCase) === comparisonPath(right, ignoreCase);
}

export function isBelow(path: string, directory: string, ignoreCase = process.platform === "darwin" || process.platform === "win32"): boolean {
    const parent = comparisonPath(directory, ignoreCase);
    const child = comparisonPath(path, ignoreCase);
    return child.startsWith(parent.endsWith(sep) ? parent : `${parent}${sep}`);
}

export function ripgrepExclusion(root: string, path: string): string {
    const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
    const relative = path.slice(prefix.length);
    const escaped = relative.split(sep)
        .map((part) => part.replace(/[\\*?\[\]{}]/g, "\\$&"))
        .join("/");
    return `!/${escaped}`;
}

export function withSkippedFoldersNotice(output: string, skips: SearchSkips, invalid = false): string {
    if (skips.paths.length === 0) return output;
    return `${output}\n${invalid ? INVALID_SKIPPED_FOLDERS_NOTICE : SKIPPED_FOLDERS_NOTICE}`;
}
