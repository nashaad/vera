import { useMemo, useState } from "react";

import { ProjectPanel } from "./ProjectPane.tsx";
import { ProjectPanelHost } from "./ProjectPanelHost.tsx";
import type { ProjectPanelId } from "./panel-protocol.ts";
import type { ProjectPanelRouterActions } from "./panel-router.ts";
import { RenameProjectDialog } from "./RenameProjectDialog.tsx";
import { selectProjectPanel, type ProjectView } from "./selection.ts";
import { useContextPanel } from "./useContextPanel.ts";
import { useThreadsPanel } from "./useThreadsPanel.ts";

// The right pane's Threads/Context panel while it renders in the native view. Both containers' hooks
// run here, so the snapshot carries the same state the in-window panel would have shown.
export function ProjectPanelMount({ view, panel, activeTab }: {
    readonly view: ProjectView;
    readonly panel: ProjectPanelId;
    readonly activeTab: string | undefined;
}) {
    const { project, coordinatorId } = view;
    const threads = useThreadsPanel(project);
    const context = useContextPanel(project, coordinatorId);
    const [renaming, setRenaming] = useState(false);
    const actions = useMemo<ProjectPanelRouterActions>(() => ({
        selectPanel: (next) => selectProjectPanel(coordinatorId, next, activeTab),
        openThread: threads.actions.openThread,
        threadMenu: threads.actions.threadMenu,
        requestRenameProject: () => setRenaming(true),
        saveDescription: context.actions.saveDescription,
        addFolder: context.actions.addFolder,
        requestRemoveFolder: context.actions.requestRemoveFolder,
        confirmRemoveFolder: context.actions.confirmRemoveFolder,
        cancelRemoveFolder: context.actions.cancelRemoveFolder,
        revealFolder: context.actions.revealFolder,
        enterRoot: context.actions.enterRoot,
        enterFolder: context.actions.enterFolder,
        leaveFolder: context.actions.leaveFolder,
        goBack: context.actions.goBack,
        loadFilePage: context.actions.loadFilePage,
        openFile: context.actions.openFile,
        openArtifact: context.actions.openArtifact,
    }), [coordinatorId, activeTab, threads.actions, context.actions]);
    const model = useMemo(() => ({
        project: { id: project.id, title: project.title, coordinatorId },
        panel,
        threads: threads.groups,
        context: context.context,
    }), [project.id, project.title, coordinatorId, panel, threads.groups, context.context]);
    return <>
        <ProjectPanelHost model={model} actions={actions} fallback={<ProjectPanel view={view} panel={panel} />} />
        {renaming ? <RenameProjectDialog project={project} onClose={() => setRenaming(false)} /> : null}
    </>;
}
