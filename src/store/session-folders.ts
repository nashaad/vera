// Folders a session works in besides its own, as changed by the user during a chat.

import { isSessionRoot, MAX_SESSION_ROOTS } from "./session-roots.ts";

export interface SessionFolderChange {
    readonly type: "session_folder";
    readonly id: string;
    readonly timestamp: string;
    readonly path: string;
    readonly change: "added" | "removed";
}

/** Written once the model has been told about a change. */
export interface SessionFolderAnnouncement {
    readonly type: "session_folder_announced";
    readonly changeId: string;
    /** The message that told the model. A rewind past it makes the change unannounced again. */
    readonly messageId: string;
    readonly timestamp: string;
}

export type AddFolderOutcome = "added" | "already_listed" | "too_many";

export interface SessionFolderState {
    /** Listed folders: launch write roots and every folder added later. */
    readonly listed: readonly string[];
    /** Listed folders the user added, which work like the session's own folder. */
    readonly added: readonly string[];
    /** Launch write roots still listed. */
    readonly writeRoots: readonly string[];
}

export function sessionFolderState(
    header: { readonly writeRoots?: readonly string[]; readonly addedFolders?: readonly string[] },
    changes: readonly SessionFolderChange[],
): SessionFolderState {
    const writeRoots = new Set(header.writeRoots);
    const added = new Set(header.addedFolders);
    const listed = new Set([...writeRoots, ...added]);
    for (const { path, change } of changes) {
        if (change === "added") {
            added.add(path);
            listed.add(path);
        } else {
            writeRoots.delete(path);
            added.delete(path);
            listed.delete(path);
        }
    }
    return { listed: [...listed], added: [...added], writeRoots: [...writeRoots] };
}

export function canAddFolder(state: SessionFolderState, path: string): AddFolderOutcome {
    if (state.added.includes(path)) return "already_listed";
    if (!state.listed.includes(path) && state.listed.length >= MAX_SESSION_ROOTS) return "too_many";
    return "added";
}

export function isSessionFolderChange(value: Record<string, unknown>): boolean {
    return value.type === "session_folder"
        && typeof value.id === "string"
        && value.id.length > 0
        && typeof value.timestamp === "string"
        && isSessionRoot(value.path)
        && (value.change === "added" || value.change === "removed");
}

export function isSessionFolderAnnouncement(value: Record<string, unknown>): boolean {
    return value.type === "session_folder_announced"
        && typeof value.changeId === "string"
        && value.changeId.length > 0
        && typeof value.messageId === "string"
        && value.messageId.length > 0
        && typeof value.timestamp === "string";
}
