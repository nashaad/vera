import { Fragment, useState } from "react";

import { composerDraft } from "../composer/draft-state.ts";
import { MAX_PROJECT_FOLDERS } from "../protocol/projects.ts";
import type { ProjectSummary } from "../protocol/projects.ts";
import { addProjectFolder, useProjectFolders } from "./folders.ts";
import { useProjectView } from "./selection.ts";
import { projectThreads } from "./threadRows.ts";

interface Starter {
    readonly label: string;
    readonly text: string;
}

const STARTERS: readonly Starter[] = [
    { label: "Make a plan", text: "Help me plan the work for this project." },
    { label: "Pick up recent work", text: "Look at my recent sessions and suggest what to continue in this project." },
];

function fillComposer(button: HTMLButtonElement, agentId: string, contentId: string | undefined, text: string): void {
    if (contentId !== undefined) composerDraft(contentId, agentId).set("text", text, "");
    const page = button.closest(".live-content");
    const input = page?.querySelector<HTMLTextAreaElement>(".composer-input") ?? document.querySelector<HTMLTextAreaElement>(".composer-input");
    input?.focus();
}

// A project whose coordinator has not had a turn yet: a greeting and starters for the first move.
export function ProjectStart({ project, agentId, contentId }: {
    readonly project: ProjectSummary;
    readonly agentId: string;
    readonly contentId: string | undefined;
}) {
    const [adding, setAdding] = useState(false);
    const [failure, setFailure] = useState<string>();
    const folderState = useProjectFolders(project.id);
    const folders = folderState.folders ?? [];
    const atFolderLimit = folders.length >= MAX_PROJECT_FOLDERS;
    const addFolder = async (): Promise<void> => {
        const bridge = window.veraDesktop;
        if (bridge?.chooseFolder === undefined) {
            setFailure("The folder picker is not available.");
            return;
        }
        setFailure(undefined);
        let picked: string | undefined;
        try {
            picked = await bridge.chooseFolder();
        } catch {
            setFailure("The folder picker could not open.");
            return;
        }
        if (picked === undefined) return;
        setAdding(true);
        const result = await addProjectFolder(project.id, picked);
        setAdding(false);
        if (!result.ok) setFailure(result.reason);
    };
    return <div className="project-start" data-project-start={project.id}>
        <h2 className="project-start-greeting">What should we work on in {project.title}?</h2>
        <div className="project-start-actions">
            {STARTERS.map((starter, index) => <Fragment key={starter.label}>
                <button type="button" className="project-start-action"
                    onClick={(event) => fillComposer(event.currentTarget, agentId, contentId, starter.text)}>
                    {starter.label}
                </button>
                {index === 0 ? <button type="button" className="project-start-action"
                    disabled={adding || atFolderLimit}
                    title={atFolderLimit ? `A project lists at most ${MAX_PROJECT_FOLDERS} folders.` : undefined}
                    onClick={() => void addFolder()}>
                    {adding ? "Adding folder..." : "Add a folder"}
                </button> : null}
            </Fragment>)}
        </div>
        {failure !== undefined ? <p className="project-start-error" role="alert">{failure}</p> : null}
    </div>;
}

export function EmptyTranscript({ agentId, contentId }: { readonly agentId: string; readonly contentId: string | undefined }) {
    const view = useProjectView();
    if (view !== undefined && view.coordinatorId === agentId && projectThreads(view.project).length === 0) {
        return <ProjectStart project={view.project} agentId={agentId} contentId={contentId} />;
    }
    return <p className="transcript-empty">Nothing has been said in this session yet.</p>;
}
