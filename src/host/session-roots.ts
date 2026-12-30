import { stat, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, sep } from "node:path";

import type { SessionRootProblem } from "../engine/protocol.ts";
import { canonicalPermissionPath } from "../engine/workspace-scope.ts";
import { selectedVeraHome } from "../profile-paths.ts";
import { MAX_SESSION_ROOTS } from "../store/session-roots.ts";
import { UserFacingError } from "../user-facing-error.ts";

type RootKind = "write" | "read";

const ROOT_LABELS: Readonly<Record<RootKind, string>> = {
    write: "Write root",
    read: "Read root",
};

export function resolveSessionWriteRoots(
    roots: readonly string[] | undefined,
): Promise<readonly string[] | undefined> {
    return resolveSessionRoots(roots, "write");
}

export function resolveSessionReadRoots(
    roots: readonly string[] | undefined,
): Promise<readonly string[] | undefined> {
    return resolveSessionRoots(roots, "read");
}

// Resolves launch-time roots to the canonical directories stored in the
// session header. Existence, type and protected paths are checked here; a
// header read later checks syntax only.
async function resolveSessionRoots(
    roots: readonly string[] | undefined,
    kind: RootKind,
): Promise<readonly string[] | undefined> {
    if (roots === undefined || roots.length === 0) {
        return undefined;
    }
    if (roots.length > MAX_SESSION_ROOTS) {
        throw new UserFacingError(
            `A session can have at most ${MAX_SESSION_ROOTS} ${kind} roots.`,
        );
    }
    const resolved = new Set<string>();
    for (const root of roots) {
        resolved.add(await resolveRoot(root, ROOT_LABELS[kind]));
    }
    return [...resolved];
}

const ROOT_PROBLEMS: Readonly<Record<SessionRootProblem, (label: string, root: string) => string>> = {
    invalid_path: (label, root) => root.trim().length === 0
        ? `${label} must not be empty.`
        : root.includes("\0") ? `${label} must be a valid path.` : `${label} ${root} must be an absolute path.`,
    missing: (label, root) => `${label} ${root} does not exist.`,
    not_a_directory: (label, root) => `${label} ${root} is not a directory.`,
    filesystem_root: (label, root) => `${label} ${root} is the filesystem root.`,
    home: (label, root) => `${label} ${root} is the home directory.`,
    contains_home: (label, root) => `${label} ${root} contains the home directory.`,
    vera_home: (label, root) => `${label} ${root} overlaps Vera's home.`,
};

export type SessionRootCheck =
    | { readonly path: string }
    | { readonly problem: SessionRootProblem };

/** The canonical directory a root names, or why it cannot be one. */
export async function checkSessionRoot(root: string): Promise<SessionRootCheck> {
    if (root.trim().length === 0 || root.includes("\0") || !isAbsolute(root)) {
        return { problem: "invalid_path" };
    }
    let canonical: string;
    try {
        canonical = await realpath(root);
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ENOTDIR") return { problem: "missing" };
        throw error;
    }
    if (!(await stat(canonical)).isDirectory()) return { problem: "not_a_directory" };
    if (dirname(canonical) === canonical) return { problem: "filesystem_root" };
    const home = canonicalPermissionPath(homedir());
    const veraHome = canonicalPermissionPath(selectedVeraHome());
    if (canonical === home) return { problem: "home" };
    if (containsPath(canonical, home)) return { problem: "contains_home" };
    if (containsPath(canonical, veraHome) || containsPath(veraHome, canonical)) {
        return { problem: "vera_home" };
    }
    return { path: canonical };
}

async function resolveRoot(root: string, label: string): Promise<string> {
    const checked = await checkSessionRoot(root);
    if ("problem" in checked) {
        throw new UserFacingError(ROOT_PROBLEMS[checked.problem](label, root));
    }
    return checked.path;
}

function containsPath(parent: string, child: string): boolean {
    return child === parent || child.startsWith(`${parent}${sep}`);
}
