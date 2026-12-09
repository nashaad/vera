// Path and text helpers for the Files view.
import type { ProjectFileRoot } from "../protocol/projects.ts";
import { uiPlatform, windowsPathUnder } from "../session/windows-paths.ts";

export function childPath(parent: string, name: string): string {
    const separator = separatorOf(parent);
    return parent.endsWith(separator) ? `${parent}${name}` : `${parent}${separator}${name}`;
}

// The path below the session folder, or the whole path when it is not below it.
export function pathUnder(root: string, path: string): string {
    if (uiPlatform() === "win32") return windowsPathUnder(root, path);
    const separator = separatorOf(root);
    const base = root.endsWith(separator) ? root : `${root}${separator}`;
    return path.startsWith(base) && path.length > base.length ? path.slice(base.length) : path;
}

export function byteSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// Whether path is the root itself or below it.
export function under(root: string, path: string): boolean {
    return path === root || pathUnder(root, path) !== path;
}

// A file opened outside the view's folder keeps its own root. Until the root list lands,
// it waits instead of reading through the view folder, which would refuse it.
export function previewFolderFor(input: {
    readonly opened: string | undefined;
    readonly folder: string;
    readonly roots: readonly ProjectFileRoot[];
    readonly rootsLoaded: boolean;
}): string | undefined {
    const opened = input.opened;
    if (opened === undefined) return input.folder;
    if (under(input.folder, opened)) return input.folder;
    if (!input.rootsLoaded) return undefined;
    const match = input.roots.find((root) => under(root.path, opened))?.path;
    return match ?? input.folder;
}

function separatorOf(path: string): string {
    return path.includes("/") || !path.includes("\\") ? "/" : "\\";
}
