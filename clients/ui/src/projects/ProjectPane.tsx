import type { ProjectView } from "./selection.ts";
import { selectProjectPanel } from "./selection.ts";
import { projectThreads } from "./threadRows.ts";
import { ContextPanel } from "./ContextPanel.tsx";
import { ThreadsPanel } from "./ThreadsPanel.tsx";

export function ProjectTabButtons({ view, panel, activeTab, open }: {
    readonly view: ProjectView;
    readonly panel: "threads" | "context" | undefined;
    readonly activeTab: string | undefined;
    readonly open: boolean;
}) {
    const count = projectThreads(view.project).length;
    const select = (next: "threads" | "context"): void => {
        if (open && panel === next) return;
        selectProjectPanel(view.coordinatorId, next, activeTab);
    };
    return <>
        <span className="switcher-pill project-switcher-pill" role="presentation" data-active={open && panel === "threads"}>
            <button type="button" className="switcher-item" role="tab" aria-selected={open && panel === "threads"}
                data-active={open && panel === "threads"}
                aria-label={`Threads, ${count} ${count === 1 ? "thread" : "threads"}`} title="Threads"
                data-project-tab="threads" onClick={() => select("threads")}>
                <span className="switcher-title">Threads</span>
                <span className="project-tab-count" aria-hidden="true">{count}</span>
            </button>
        </span>
        <span className="switcher-pill project-switcher-pill" role="presentation" data-active={open && panel === "context"}>
            <button type="button" className="switcher-item" role="tab" aria-selected={open && panel === "context"}
                data-active={open && panel === "context"}
                aria-label="Context" title="Context" data-project-tab="context" onClick={() => select("context")}>
                <span className="switcher-title">Context</span>
            </button>
        </span>
    </>;
}

export function ProjectBreadcrumb({ title, onThreads }: { readonly title: string; readonly onThreads: () => void }) {
    return <nav className="project-breadcrumb" aria-label="Breadcrumb">
        <button type="button" className="project-breadcrumb-link" onClick={onThreads}>Threads</button>
        <span className="project-breadcrumb-sep" aria-hidden="true">{">"}</span>
        <span className="project-breadcrumb-title" title={title}>{title}</span>
    </nav>;
}

export function ProjectFollowBar({ view, thread, title, following, onBack }: {
    readonly view: ProjectView;
    readonly thread: boolean;
    readonly title: string;
    readonly following: string;
    readonly onBack: () => void;
}) {
    return <div className="project-follow-bar" data-project={view.project.id}>
        {thread
            ? <ProjectBreadcrumb title={title} onThreads={onBack} />
            : <span className="project-following">Following: {following}</span>}
    </div>;
}

export function ProjectPanel({ view, panel }: { readonly view: ProjectView; readonly panel: "threads" | "context" }) {
    return <div className="project-panel" data-project-panel={panel}>
        {panel === "threads"
            ? <ThreadsPanel project={view.project} />
            : <ContextPanel project={view.project} coordinatorId={view.coordinatorId} />}
    </div>;
}
