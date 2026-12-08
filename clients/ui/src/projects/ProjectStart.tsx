import { composerDraft } from "../composer/draft-state.ts";
import type { ProjectSummary } from "../protocol/projects.ts";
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

// A project whose coordinator has not had a turn yet: a greeting and starters that only fill the composer.
export function ProjectStart({ project, agentId, contentId }: {
    readonly project: ProjectSummary;
    readonly agentId: string;
    readonly contentId: string | undefined;
}) {
    return <div className="project-start" data-project-start={project.id}>
        <h2 className="project-start-greeting">What should we work on in {project.title}?</h2>
        <div className="project-start-actions">
            {STARTERS.map((starter) => <button key={starter.label} type="button" className="project-start-action"
                onClick={(event) => fillComposer(event.currentTarget, agentId, contentId, starter.text)}>
                {starter.label}
            </button>)}
        </div>
    </div>;
}

export function EmptyTranscript({ agentId, contentId }: { readonly agentId: string; readonly contentId: string | undefined }) {
    const view = useProjectView();
    if (view !== undefined && view.coordinatorId === agentId && projectThreads(view.project).length === 0) {
        return <ProjectStart project={view.project} agentId={agentId} contentId={contentId} />;
    }
    return <p className="transcript-empty">Nothing has been said in this session yet.</p>;
}
