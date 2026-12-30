import { useEffect, useState } from "react";

import type { DesktopBridge } from "../protocol/bridge.ts";
import { SESSION_FOLDER_LIMIT, folderRefusalText } from "../session/folders.ts";

export interface NewChatFolders {
    readonly folders: readonly string[];
    // False on a host that cannot give a session extra folders.
    readonly supported: boolean;
    readonly pick: () => void;
    readonly remove: (path: string) => void;
    readonly clear: () => void;
}

// The extra folders picked before the session exists. They are added to it ahead of its first turn.
export function useNewChatFolders(bridge: DesktopBridge, folder: string | undefined, attached: boolean, onProblem: (problem: string) => void): NewChatFolders {
    const [picked, setPicked] = useState<readonly string[]>([]);
    const [supported, setSupported] = useState(false);
    useEffect(() => {
        if (!attached) return undefined;
        let current = true;
        void bridge.sessionFoldersSupported?.().then((answer) => {
            if (current) setSupported(answer);
        });
        return () => { current = false; };
    }, [bridge, attached]);

    // The main folder is already the session's, so it is never listed twice.
    const folders = folder === undefined ? [] : picked.filter((path) => path !== folder);

    const add = (paths: readonly string[]): void => {
        setPicked((current) => {
            const all = [...new Set([...current, ...paths])].filter((path) => path !== folder);
            if (all.length > SESSION_FOLDER_LIMIT) onProblem(folderRefusalText("too_many"));
            return all.slice(0, SESSION_FOLDER_LIMIT);
        });
    };

    return {
        folders,
        supported,
        pick: () => { void bridge.chooseFolders().then(add); },
        remove: (path) => setPicked((current) => current.filter((candidate) => candidate !== path)),
        clear: () => setPicked([]),
    };
}
