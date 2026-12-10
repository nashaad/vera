import { ContextPanelView } from "./ContextPanelView.tsx";
import type { ProjectPanelCommandBody, ProjectPanelSnapshot } from "./panel-protocol.ts";
import { ThreadsPanelView } from "./ThreadsPanelView.tsx";

// The panel renderer's whole app: one snapshot in, commands out. It deliberately knows nothing
// about the host connection, the workbench or the desktop bridge.
export function ProjectPanelSurface({ snapshot, onCommand }: {
    readonly snapshot: ProjectPanelSnapshot;
    readonly onCommand: (command: ProjectPanelCommandBody) => void;
}) {
    if (snapshot.panel === "threads") {
        return <div className="project-panel" data-project-panel="threads">
            <ThreadsPanelView groups={snapshot.threads}
                onOpenThread={(threadId) => onCommand({ type: "openThread", threadId })}
                onThreadMenu={(threadId, anchor) => onCommand({ type: "threadMenu", threadId, anchor })} />
        </div>;
    }
    return <div className="project-panel" data-project-panel="context">
        <ContextPanelView {...snapshot.context} projectTitle={snapshot.project.title}
            onRequestRenameProject={() => onCommand({ type: "requestRenameProject" })}
            onSaveDescription={(text, version) => onCommand({ type: "saveDescription", text, version })}
            onAddFolder={() => onCommand({ type: "addFolder" })}
            onRequestRemoveFolder={(folder) => onCommand({ type: "requestRemoveFolder", folder })}
            onConfirmRemoveFolder={(folder) => onCommand({ type: "confirmRemoveFolder", folder })}
            onCancelRemoveFolder={() => onCommand({ type: "cancelRemoveFolder" })}
            onRevealFolder={(folder) => onCommand({ type: "revealFolder", folder })}
            onEnterRoot={(path) => onCommand({ type: "enterRoot", path })}
            onEnterFolder={(path) => onCommand({ type: "enterFolder", path })}
            onLeaveFolder={() => onCommand({ type: "leaveFolder" })}
            onGoBack={() => onCommand({ type: "goBack" })}
            onLoadFilePage={(page) => onCommand({ type: "loadFilePage", page })}
            onOpenFile={(path) => onCommand({ type: "openFile", path })}
            onOpenArtifact={(sessionId, name) => onCommand({ type: "openArtifact", sessionId, name })}
        />
    </div>;
}
