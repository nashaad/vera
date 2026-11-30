import { useEffect, useRef, useState } from "react";

import { ArcDraftWarning } from "../pages/arc/ArcDraftWarning.tsx";
import { discardArcDraft, guardArcUnload } from "../pages/arc/draft-guard.ts";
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
    const [arcClose, setArcClose] = useState<"close" | "reload" | undefined>();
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
            const closing = window.veraDesktop.consumeWindowClose();
            if (guardArcUnload(event)) {
                setArcClose(closing ? "close" : "reload");
                return;
            }
            controller.beforeUnload(event, closing);
        };
        window.addEventListener("beforeunload", beforeUnload);
        return () => window.removeEventListener("beforeunload", beforeUnload);
    }, [controller]);
    if (arcClose !== undefined) return <ArcDraftWarning title={arcClose === "close" ? "Close window?" : "Reload window?"} onCancel={() => setArcClose(undefined)} onDiscard={() => {
        if (!discardArcDraft()) return;
        setArcClose(undefined);
        if (arcClose === "close") window.close();
        else window.location.reload();
    }} />;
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
