import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";

import { readRegularFileTextSync } from "../store/regular-file.ts";

export type WorkspaceScope = "workspace" | "outside_workspace";

export interface WorkspacePlacement {
    readonly scope: WorkspaceScope;
    // The path is in a checkout other than the workspace's, of the same repository.
    readonly otherWorktree: boolean;
    // An outside path under one of the session's write roots.
    readonly writeRoot: boolean;
}

// Canonical roots a placement may honor. Each list applies to one verb, so the
// caller passes only the list for the action it is placing.
export interface PlacementRoots {
    readonly writeRoots?: readonly string[];
    readonly readRoots?: readonly string[];
    // Folders the user added to the session; they apply to every verb.
    readonly addedFolders?: readonly string[];
}

interface Checkout {
    readonly root: string;
    readonly repository: string;
}

// Git refuses a longer `.git` file too.
const GIT_FILE_BYTES_LIMIT = 1024 * 1024;

export function workspaceScope(path: string, workspace: string): WorkspaceScope {
    return placeInWorkspace(path, workspace).scope;
}

// The git directory a linked worktree shares with its main checkout, or
// undefined for a main checkout and for a submodule, which keeps its own.
// A linked worktree's `.git` is a pointer whose git directory names the
// shared one in `commondir`; a submodule's pointer has none.
export function linkedWorktreeSharedDirectory(
    workspace: string,
): string | undefined {
    const here = checkoutOf(resolve(workspace));
    if (here === undefined) {
        return undefined;
    }
    const gitDirectory = pointerGitDirectory(here.root);
    if (gitDirectory === undefined) {
        return undefined;
    }
    const shared = commonDirectory(gitDirectory);
    return shared === gitDirectory ? undefined : realPath(shared);
}

// Every other checkout of the workspace's repository, read from the shared
// git directory.
export function otherCheckoutRoots(workspace: string): readonly string[] {
    const here = checkoutOf(resolve(workspace));
    if (here === undefined) {
        return [];
    }
    const roots = new Set<string>();
    const add = (root: string) => {
        const canonical = canonicalPermissionPath(root);
        if (canonical === here.root) return;
        roots.add(canonical);
    };
    add(dirname(here.repository));
    let names: string[];
    try {
        names = readdirSync(join(here.repository, "worktrees"));
    } catch {
        names = [];
    }
    for (const name of names) {
        try {
            const gitdir = readSmallFile(
                join(here.repository, "worktrees", name, "gitdir"),
            ).trim();
            if (gitdir === "") continue;
            add(dirname(resolve(gitdir)));
        } catch {
            // A worktree pruned between readdir and read is already gone.
        }
    }
    return [...roots];
}

// A checkout of the same repository other than the workspace's is outside it,
// except one whose root is under the workspace root: a worktree nested in the
// workspace, such as `.worktrees/fix`, is a workspace write. The main checkout
// seen from a worktree session, a sibling worktree and a worktree elsewhere on
// disk stay outside. A nested clone or submodule stays inside. Roots are
// compared in canonical form, so a symlink under the root that points to a
// worktree elsewhere does not become inside. A read root and an added folder
// count as inside, including one under another checkout of the repository.
export function placeInWorkspace(
    path: string,
    workspace: string,
    roots: PlacementRoots = {},
): WorkspacePlacement {
    const root = resolve(workspace);
    const requested = resolve(root, path);
    if (underRoots(requested, roots.readRoots) || underRoots(requested, roots.addedFolders)) {
        return { scope: "workspace", otherWorktree: false, writeRoot: false };
    }
    const otherWorktree = inOtherWorktree(requested, root);
    const inside = requested === root || requested.startsWith(`${root}${sep}`);
    const scope: WorkspaceScope = inside && !otherWorktree
        ? "workspace"
        : "outside_workspace";
    return {
        scope,
        otherWorktree,
        writeRoot: scope === "outside_workspace"
            && !otherWorktree
            && underRoots(requested, roots.writeRoots),
    };
}

// Whether a checkout root lies under the workspace root. Both sides are
// canonicalized, so a symlink under the root that points to a checkout
// elsewhere stays outside.
export function checkoutIsNested(
    checkoutRoot: string,
    workspace: string,
): boolean {
    return checkoutBelow(
        canonicalPermissionPath(checkoutRoot),
        canonicalPermissionPath(workspace),
    );
}

// The path the kernel opens: the realpath of the longest existing prefix, with
// the rest appended. On macOS this folds `/tmp` into `/private/tmp` and the
// default volume's case differences.
export function canonicalPermissionPath(path: string): string {
    const normalized = resolve(path);
    const rest: string[] = [];
    let prefix = normalized;
    while (true) {
        try {
            return resolve(realpathSync(prefix), ...rest);
        } catch {
            const parent = dirname(prefix);
            if (parent === prefix) return normalized;
            rest.unshift(basename(prefix));
            prefix = parent;
        }
    }
}

function underRoots(
    path: string,
    roots: readonly string[] | undefined,
): boolean {
    if (roots === undefined || roots.length === 0) return false;
    const canonical = canonicalPermissionPath(path);
    return roots.some((root) =>
        canonical === root || canonical.startsWith(`${root}${sep}`)
    );
}

// Both roots are canonical.
function checkoutBelow(checkout: string, workspace: string): boolean {
    return checkout !== workspace && checkout.startsWith(`${workspace}${sep}`);
}

// The workspace root in canonical form. An exact match is already canonical,
// so the common case costs no filesystem call.
function canonicalWorkspaceRoot(
    workspace: string,
    checkoutRoot: string,
): string {
    return workspace === checkoutRoot
        ? checkoutRoot
        : canonicalPermissionPath(workspace);
}

function inOtherWorktree(path: string, workspace: string): boolean {
    const here = checkoutOf(workspace);
    if (here === undefined) {
        return false;
    }
    const there = checkoutOf(path);
    if (
        there === undefined
        || there.root === here.root
        || there.repository !== here.repository
    ) {
        return false;
    }
    const workspaceRoot = canonicalWorkspaceRoot(workspace, here.root);
    return !checkoutBelow(there.root, workspaceRoot);
}

// The nearest enclosing checkout, and the git directory all its worktrees share.
function checkoutOf(start: string): Checkout | undefined {
    for (let directory = start; ; directory = dirname(directory)) {
        const repository = repositoryOf(directory);
        if (repository !== undefined) {
            return { root: realPath(directory), repository };
        }
        if (dirname(directory) === directory) {
            return undefined;
        }
    }
}

function pointerGitDirectory(root: string): string | undefined {
    try {
        const marker = join(root, ".git");
        if (!lstatSync(marker).isFile()) {
            return undefined;
        }
        const match = /^gitdir:\s*(.+?)\s*$/m.exec(readSmallFile(marker));
        return match === null ? undefined : resolve(root, match[1]!);
    } catch {
        return undefined;
    }
}

function repositoryOf(directory: string): string | undefined {
    const marker = join(directory, ".git");
    try {
        const stat = lstatSync(marker);
        if (stat.isDirectory()) {
            return realPath(marker);
        }
        if (!stat.isFile()) {
            return undefined;
        }
        const match = /^gitdir:\s*(.+?)\s*$/m.exec(readSmallFile(marker));
        if (match === null) {
            return undefined;
        }
        const gitDirectory = resolve(directory, match[1]!);
        return realPath(commonDirectory(gitDirectory));
    } catch {
        return undefined;
    }
}

// A linked worktree's git directory names the shared one in `commondir`; a
// submodule's has none and is its own.
function commonDirectory(gitDirectory: string): string {
    try {
        const shared = readSmallFile(join(gitDirectory, "commondir")).trim();
        return shared.length === 0 ? gitDirectory : resolve(gitDirectory, shared);
    } catch {
        return gitDirectory;
    }
}

function readSmallFile(path: string): string {
    return readRegularFileTextSync(path, GIT_FILE_BYTES_LIMIT);
}

function realPath(path: string): string {
    try {
        return realpathSync(path);
    } catch {
        return resolve(path);
    }
}
