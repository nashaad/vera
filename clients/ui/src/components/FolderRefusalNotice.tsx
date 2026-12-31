import { useEffect, useSyncExternalStore } from "react";

import {
    folderRefusalText,
    forgetFolderChange,
    lastFolderChange,
    subscribeFolderChanges,
    type FolderPlace,
} from "../session/folders.ts";
import { folderName } from "../protocol/sessionGroups.ts";
import type { FolderRefusal } from "../session/model.ts";

interface FolderRefusalNoticeProps {
    readonly place: FolderPlace;
    readonly agentId: string;
    readonly refusals: readonly FolderRefusal[] | undefined;
    readonly className: string;
}

// Refusals show only where their change was asked for, and leaving the session drops them.
export function FolderRefusalNotice({ place, agentId, refusals = [], className }: FolderRefusalNoticeProps) {
    const asked = useSyncExternalStore(subscribeFolderChanges, lastFolderChange);
    useEffect(() => () => forgetFolderChange(place), [place, agentId]);
    if (asked?.place !== place) return null;
    return refusals.map((refusal) => {
        const path = asked.paths.get(refusal.requestId);
        if (path === undefined) return null;
        const why = folderRefusalText(refusal.reason);
        // With several folders in one change, each line says which folder it is about.
        const text = asked.paths.size > 1 ? `${folderName(path)}: ${why}` : why;
        return <p key={refusal.requestId} className={className} data-tone="danger" role="alert">{text}</p>;
    });
}
