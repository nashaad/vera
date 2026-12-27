import type { ReactNode } from "react";

import { LayersIcon, ListIcon } from "../components/Icons.tsx";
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
                <ListIcon className="project-tab-icon" />
                <span className="switcher-title">Threads</span>
                <span className="project-tab-count" aria-hidden="true">{count}</span>
            </button>
        </span>
        <span className="switcher-pill project-switcher-pill" role="presentation" data-active={open && panel === "context"}>
            <button type="button" className="switcher-item" role="tab" aria-selected={open && panel === "context"}
                data-active={open && panel === "context"}
                aria-label="Context" title="Context" data-project-tab="context" onClick={() => select("context")}>
                <LayersIcon className="project-tab-icon" />
                <span className="switcher-title">Context</span>
            </button>
        </span>
    </>;
}

export function ProjectBreadcrumb({ title, onThreads, action }: {
    readonly title: string;
    readonly onThreads: () => void;
    readonly action?: ReactNode;
}) {
    return <nav className="project-breadcrumb" aria-label="Breadcrumb">
        <button type="button" className="project-breadcrumb-link" onClick={onThreads}>Threads</button>
        <span className="project-breadcrumb-sep" aria-hidden="true">{">"}</span>
        <span className="project-breadcrumb-title" title={title}>{title}</span>
        {action === undefined ? null : <span className="project-breadcrumb-action">{action}</span>}
    </nav>;
}

export function ProjectFollowBar({ view, threadId, title, following, resolved, resolvedKnown, resolving = false, onResolve, onBack }: {
    readonly view: ProjectView;
    readonly threadId: string | undefined;
    readonly title: string;
    readonly following: string;
    readonly resolved: boolean;
    readonly resolvedKnown: boolean;
    readonly resolving?: boolean;
    readonly onResolve: () => void;
    readonly onBack: () => void;
}) {
    const action = threadId !== undefined && resolvedKnown && !resolved
        ? <button type="button" className="project-breadcrumb-resolve" disabled={resolving} onClick={onResolve}>Resolve</button>
        : undefined;
    return <div className="project-follow-bar" data-project={view.project.id}>
        {threadId === undefined
            ? <span className="project-following">Following: {following}</span>
            : <ProjectBreadcrumb title={title} onThreads={onBack} action={action} />}
    </div>;
}

export function ProjectPanel({ view, panel }: { readonly view: ProjectView; readonly panel: "threads" | "context" }) {
    return <div className="project-panel" data-project-panel={panel}>
        {panel === "threads"
            ? <ThreadsPanel project={view.project} />
            : <ContextPanel project={view.project} coordinatorId={view.coordinatorId} />}
    </div>;
}
