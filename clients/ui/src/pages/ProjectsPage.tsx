import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";

import { PlusIcon } from "../components/Icons.tsx";
import { NewProjectDialog } from "../projects/NewProjectDialog.tsx";
import { ProjectRows } from "../projects/ProjectRows.tsx";
import { projectViewState } from "../projects/selection.ts";
import {
    canShowMoreProjects, MAX_PROJECTS, projectListCapped, releaseExtraProjectPages, showMoreProjects, useLoadedProjects,
    type ProjectsState,
} from "../projects/store.ts";
import { useProjectOpeners } from "../projects/useProjectOpeners.ts";
import { toggleProjectPin, usePinnedProjects } from "../state/usePins.ts";
import { useSessionTags } from "../state/useSessionTags.ts";
import { useViewEnvironment } from "../views/env.tsx";
import { PageTitleRow, TitledPage } from "./TitledPage.tsx";

export function ProjectsPage({ visible = true }: { readonly visible?: boolean }) {
    const { connection } = useViewEnvironment();
    const projects = useLoadedProjects();
    const pinned = usePinnedProjects();
    const tags = useSessionTags();
    const [creating, setCreating] = useState(false);
    const sessionRows = connection.sessionRows;
    const rows = useMemo(() => new Map((sessionRows ?? []).map((row) => [row.id, row] as const)), [sessionRows]);
    const { openRow, openCreated } = useProjectOpeners(rows);
    // A full page stays mounted while another one covers it, so hiding it counts as leaving.
    useEffect(() => {
        if (!visible) return;
        return () => releaseExtraProjectPages(projectViewState()?.project.id);
    }, [visible]);

    // The extension that owns projects can be turned off, which takes the bridge with it.
    if (window.veraDesktop?.projects === undefined) {
        return (
            <TitledPage>
                <PageTitleRow title="Projects" />
                <p className="view-note">Projects are turned off.</p>
            </TitledPage>
        );
    }
    return (
        <TitledPage>
            <PageTitleRow title="Projects" className="project-page-head">
                <button type="button" className="button project-new-button" onClick={() => setCreating(true)}>
                    <PlusIcon />
                    New project
                </button>
            </PageTitleRow>
            <ListNote state={projects} />
            <div className="session-group project-page-list" data-kind="projects">
                <ProjectRows
                    projects={projects.projects}
                    rows={rows}
                    now={Date.now()}
                    pinned={pinned}
                    tags={tags}
                    onOpenProject={openRow}
                    onTogglePin={toggleProjectPin}
                />
                <ListEnd state={projects} />
            </div>
            {creating ? createPortal(
                <NewProjectDialog bridge={window.veraDesktop} onCreated={openCreated} onClose={() => setCreating(false)} />,
                document.body,
            ) : null}
        </TitledPage>
    );
}

function ListNote({ state }: { readonly state: ProjectsState }) {
    if (state.status === "error") return <p className="view-note">Projects could not be loaded.</p>;
    if (state.status === "ready" && state.projects.length === 0) return <p className="view-note">No projects yet.</p>;
    return null;
}

function ListEnd({ state }: { readonly state: ProjectsState }) {
    if (canShowMoreProjects(state)) {
        return <button type="button" className="sessions-show-more" onClick={showMoreProjects}>Show more</button>;
    }
    if (!projectListCapped(state)) return null;
    return (
        <p className="view-note project-list-note" data-project-cap="true">
            {`Showing the ${MAX_PROJECTS} most recently updated of ${state.total} projects`}
        </p>
    );
}
