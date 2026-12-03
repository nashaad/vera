import type { NewChatFolder } from "../composer/newChatFolder.ts";
import type { Route } from "../pages/routes.ts";
import type { DesktopBridge } from "../protocol/bridge.ts";
import { sessionForPlacement, type ActiveSession, type RightSessionPlacement } from "../session/activeSession.ts";

interface SessionFilesSource {
    readonly kind: "session";
    readonly bridge: DesktopBridge;
    readonly folder: string;
    readonly session: ActiveSession;
}

interface NewChatFilesSource {
    readonly kind: "new-chat";
    readonly bridge: DesktopBridge;
    readonly folder: string;
}

interface EmptyFilesSource {
    readonly kind: "empty";
    readonly reason: string;
}

export type FolderFilesSource = SessionFilesSource | NewChatFilesSource;
export type FilesSource = FolderFilesSource | EmptyFilesSource;

export function filesSource(route: Route, session: ActiveSession | undefined, newChat: NewChatFolder | undefined, rightPane?: RightSessionPlacement): FilesSource {
    const primary = sessionForPlacement(route, session, rightPane);
    if (route.kind === "session" || primary !== undefined) {
        if (primary === undefined) {
            return { kind: "empty", reason: "Open a session to see its files." };
        }
        if (primary.folder === undefined || primary.folder === "") {
            return { kind: "empty", reason: "This session has no folder." };
        }
        return { kind: "session", bridge: primary.bridge, folder: primary.folder, session: primary };
    }
    if (route.kind === "home") {
        if (newChat?.route !== route || newChat.folder === undefined || newChat.folder === "") {
            return { kind: "empty", reason: "Pick a folder to see its files." };
        }
        return { kind: "new-chat", bridge: newChat.bridge, folder: newChat.folder };
    }
    return { kind: "empty", reason: "Open a session to see its files." };
}
