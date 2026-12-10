import { useState } from "react";

import type { ProjectSummary } from "../protocol/projects.ts";
import { ContextPanelView } from "./ContextPanelView.tsx";
import { RenameProjectDialog } from "./RenameProjectDialog.tsx";
import { useContextPanel } from "./useContextPanel.ts";

export interface ContextPanelProps {
    readonly project: ProjectSummary;
    readonly coordinatorId: string;
}

export function ContextPanel({ project, coordinatorId }: ContextPanelProps) {
    const { context, actions } = useContextPanel(project, coordinatorId);
    const [renaming, setRenaming] = useState(false);
    return (
        <>
            <ContextPanelView
                key={project.id}
                projectTitle={project.title}
                description={context.description}
                folders={context.folders}
                artifacts={context.artifacts}
                roots={context.roots}
                {...(context.location === undefined ? {} : { location: context.location })}
                files={context.files}
                onRequestRenameProject={() => setRenaming(true)}
                onSaveDescription={actions.saveDescription}
                onAddFolder={actions.addFolder}
                onRequestRemoveFolder={actions.requestRemoveFolder}
                onConfirmRemoveFolder={actions.confirmRemoveFolder}
                onCancelRemoveFolder={actions.cancelRemoveFolder}
                onRevealFolder={actions.revealFolder}
                onEnterRoot={actions.enterRoot}
                onEnterFolder={actions.enterFolder}
                onLeaveFolder={actions.leaveFolder}
                onGoBack={actions.goBack}
                onLoadFilePage={actions.loadFilePage}
                onOpenFile={actions.openFile}
                onOpenArtifact={actions.openArtifact}
            />
            {renaming ? <RenameProjectDialog project={project} onClose={() => setRenaming(false)} /> : null}
        </>
    );
}
