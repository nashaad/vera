import { freshRequestId } from "../composer/requests.ts";
import type { DesktopBridge } from "../protocol/bridge.ts";

// The session's extra folders. Replies land in the watch as `folders` and `folderRefusals`.

export type FolderPlace = "composer" | "pane";

interface FolderChange {
    readonly place: FolderPlace;
    // Each request sent for this change, with the folder it names.
    readonly paths: ReadonlyMap<string, string>;
}

// Only the newest change, so starting one drops the refusals of the one before.
let lastChange: FolderChange | undefined;
const listeners = new Set<() => void>();

function setLastChange(change: FolderChange | undefined): void {
    lastChange = change;
    for (const listener of listeners) listener();
}

export function lastFolderChange(): FolderChange | undefined {
    return lastChange;
}

export function subscribeFolderChanges(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function forgetFolderChange(place: FolderPlace): void {
    if (lastChange?.place === place) setLastChange(undefined);
}

// Returns how to name one folder of the new change: each call gives that folder its own request id.
function startFolderChange(place: FolderPlace): (path: string) => string {
    const paths = new Map<string, string>();
    setLastChange({ place, paths });
    return (path) => {
        const requestId = freshRequestId("folder");
        paths.set(requestId, path);
        setLastChange({ place, paths });
        return requestId;
    };
}

export const SESSION_FOLDER_LIMIT = 16;
export const ADD_FOLDER_LABEL = "Add folder…";

const REFUSAL_TEXT: Readonly<Record<string, string>> = {
    invalid_path: "That is not a folder path.",
    missing: "That folder no longer exists.",
    not_a_directory: "That is not a folder.",
    filesystem_root: "The whole disk cannot be added.",
    home: "Your home folder cannot be added.",
    contains_home: "A folder that holds your home folder cannot be added.",
    vera_home: "Vera's own folder cannot be added.",
    too_many: "A session can have at most 16 extra folders.",
    not_listed: "That folder is no longer listed.",
    unavailable: "Folders cannot be changed in this session.",
};

export function folderRefusalText(reason: string): string {
    return REFUSAL_TEXT[reason] ?? "The folders could not be changed.";
}

// The host reads one command per line, so each ends with a newline.
function commandLine(command: object): string {
    return `${JSON.stringify(command)}\n`;
}

export function listFoldersCommand(requestId: string): string {
    return commandLine({ type: "list_session_folders", requestId });
}

export function addFolderCommand(requestId: string, path: string): string {
    return commandLine({ type: "add_session_folder", requestId, path });
}

export async function pickAndAddFolders(
    bridge: DesktopBridge,
    send: (line: string) => void,
    place: FolderPlace,
): Promise<void> {
    const name = startFolderChange(place);
    const paths = await bridge.chooseFolders?.() ?? [];
    for (const path of paths) send(addFolderCommand(name(path), path));
}

export function removeFolder(send: (line: string) => void, path: string, place: FolderPlace): void {
    const requestId = startFolderChange(place)(path);
    send(commandLine({ type: "remove_session_folder", requestId, path }));
}
