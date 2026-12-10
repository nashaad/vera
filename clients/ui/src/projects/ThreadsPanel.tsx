import type { ProjectSummary } from "../protocol/projects.ts";
import { ThreadsPanelView } from "./ThreadsPanelView.tsx";
import { useThreadsPanel } from "./useThreadsPanel.ts";

// Adapts the main renderer's work list to the panel's presentational view. The panel page swaps
// this context for the snapshot adapter; the view itself is shared.
export function ThreadsPanel({ project }: { readonly project: ProjectSummary }) {
    const { groups, actions } = useThreadsPanel(project);
    return <ThreadsPanelView groups={groups} onOpenThread={actions.openThread} onThreadMenu={actions.threadMenu} />;
}
