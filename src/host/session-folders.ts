// Checks the paths a user adds to or removes from a running session.

import { homedir } from "node:os";
import { join, resolve } from "node:path";

import type { SessionFolderControl, SessionFolderResult } from "../engine/protocol.ts";
import { canonicalPermissionPath } from "../engine/workspace-scope.ts";
import type { SessionStore } from "../store/session-store.ts";
import { checkSessionRoot } from "./session-roots.ts";

export function sessionFolderControl(store: SessionStore): SessionFolderControl {
    return {
        list: () => store.sessionFolders(),
        add: (path) => addSessionFolder(store, path),
        remove: (path) => removeSessionFolder(store, path),
    };
}

async function addSessionFolder(store: SessionStore, requested: string): Promise<SessionFolderResult> {
    const checked = await checkSessionRoot(absoluteFrom(store.header.cwd, requested));
    if ("problem" in checked) return { ok: false, reason: checked.problem };
    if (checked.path !== canonicalPermissionPath(store.header.cwd)) {
        if (await store.addFolder(checked.path) === "too_many") return { ok: false, reason: "too_many" };
    }
    return { ok: true, folders: store.sessionFolders() };
}

// A listed folder may have been deleted or moved, so it matches by name before the filesystem is asked.
async function removeSessionFolder(store: SessionStore, requested: string): Promise<SessionFolderResult> {
    const path = absoluteFrom(store.header.cwd, requested);
    const removed = await store.removeFolder(path) || await store.removeFolder(canonicalPermissionPath(path));
    return removed ? { ok: true, folders: store.sessionFolders() } : { ok: false, reason: "not_listed" };
}

/** `~` means the user's home; anything else not absolute is read from the session folder. */
function absoluteFrom(cwd: string, requested: string): string {
    const path = requested.trim();
    if (path.length === 0 || path.includes("\0")) return path;
    if (path === "~") return homedir();
    if (path.startsWith("~/")) return join(homedir(), path.slice(2));
    return resolve(cwd, path);
}
