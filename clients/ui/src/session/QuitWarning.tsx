import { useEffect, useRef, useState } from "react";

import type { ListAgents } from "../protocol/backgroundCommands.ts";
import { watchedDesktopSessions } from "../protocol/watchedSessions.ts";
import { discardAllDrafts, dirtyDraftPaths, saveAllDrafts } from "../views/file-drafts.ts";
import { fileTabLabels } from "../views/file-tabs.ts";
import { CloseDirtyFilesSheet } from "../views/FileDraftSheets.tsx";
import { QuitBackgroundCommandsSheet } from "./QuitBackgroundCommandsSheet.tsx";
import { QuitWarningController, type DirtyFilesWarning, type QuitWarning as Warning } from "./quitWarning.ts";

export function QuitWarning({ listAgents }: { readonly listAgents: ListAgents }) {
    const [warning, setWarning] = useState<Warning | undefined>();
    const [dirty, setDirty] = useState<DirtyFilesWarning | undefined>();
    const latestListAgents = useRef(listAgents);
    latestListAgents.current = listAgents;
    const [controller] = useState(() => new QuitWarningController({
        watchedSessions: watchedDesktopSessions,
        listAgents: (options) => latestListAgents.current(options),
        closeSession: (agentId) => window.veraDesktop.closeSession(agentId),
        showWarning: setWarning,
        fileDrafts: () => ({ paths: dirtyDraftPaths, saveAll: saveAllDrafts, discardAll: discardAllDrafts }),
        showDirty: setDirty,
        closeWindow: () => window.close(),
    }));
    useEffect(() => {
        const beforeUnload = (event: BeforeUnloadEvent): void => {
            controller.beforeUnload(event, window.veraDesktop.consumeWindowClose());
        };
        window.addEventListener("beforeunload", beforeUnload);
        return () => window.removeEventListener("beforeunload", beforeUnload);
    }, [controller]);
    if (dirty !== undefined) return (
        <CloseDirtyFilesSheet
            labels={fileTabLabels(dirty.paths).map((entry) => entry.label)}
            busy={dirty.busy}
            error={dirty.error}
            onSave={() => { void controller.saveDirty(); }}
            onDiscard={() => controller.discardDirty()}
            onCancel={() => controller.cancelDirty()}
        />
    );
    if (warning === undefined) return null;
    return (
        <QuitBackgroundCommandsSheet
            count={warning.count}
            onCancel={() => controller.cancel()}
            onKeepRunning={() => controller.keepRunning()}
            onStop={() => { void controller.stopAndQuit(); }}
        />
    );
}
