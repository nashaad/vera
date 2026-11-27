import type { NewChatFolder } from "../composer/newChatFolder.ts";
import type { Route } from "../pages/routes.ts";
import type { DesktopBridge } from "../protocol/bridge.ts";
import type { ActiveSession } from "../session/activeSession.ts";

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

export function filesSource(route: Route, session: ActiveSession | undefined, newChat: NewChatFolder | undefined): FilesSource {
    if (route.kind === "session") {
        if (session === undefined || session.agentId !== route.agentId) {
            return { kind: "empty", reason: "Open a session to see its files." };
        }
        if (session.folder === undefined || session.folder === "") {
            return { kind: "empty", reason: "This session has no folder." };
        }
        return { kind: "session", bridge: session.bridge, folder: session.folder, session };
    }
    if (route.kind === "home") {
        if (newChat?.route !== route || newChat.folder === undefined || newChat.folder === "") {
            return { kind: "empty", reason: "Pick a folder to see its files." };
        }
        return { kind: "new-chat", bridge: newChat.bridge, folder: newChat.folder };
    }
    return { kind: "empty", reason: "Open a session to see its files." };
}
