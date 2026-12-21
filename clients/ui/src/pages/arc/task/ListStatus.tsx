import type { TaskPageList, TaskPageListSnapshot } from "./paged-list.ts";
import { useArcDesktop } from "../ArcDesktop.tsx";

interface CountLabels {
    singular: string;
    plural: string;
}

interface ListStatusProps<T> {
    label: string;
    countLabels?: CountLabels;
    empty: string;
    state: TaskPageListSnapshot<T>;
    list: TaskPageList<T>;
}

function singularLabel(label: string): string {
    const lower = label.toLowerCase();
    if (lower.endsWith("ies")) return `${lower.slice(0, -3)}y`;
    return lower.endsWith("s") ? lower.slice(0, -1) : lower;
}

export function ListStatus<T>({ label, countLabels, empty, state, list }: ListStatusProps<T>) {
    const desktop = useArcDesktop();
    if (state.status === "unknown" || state.status === "loading") {
        return <p className="arc-meta" role="status" data-loading="">Loading {label.toLowerCase()}.</p>;
    }
    if (state.status === "failed") {
        return (
            <div>
                <p className="arc-meta" role="alert">{label} could not be loaded: {state.error}</p>
                <button type="button" className={desktop ? "ghost-btn" : undefined} onClick={() => void list.load()}>Retry {label.toLowerCase()}</button>
            </div>
        );
    }
    const count = state.items.length;
    const countLabel = count === 1
        ? countLabels?.singular ?? singularLabel(label)
        : countLabels?.plural ?? label.toLowerCase();
    return (
        <div>
            {count === 0 ? <p className="arc-meta">{empty}</p> : null}
            {state.error ? <p className="arc-meta" role="alert">{label} could not be loaded: {state.error}</p> : null}
            {state.capped ? <p className="arc-meta">Showing the first {count} {countLabel}.</p> : null}
            {state.nextCursor !== null ? (
                <button type="button" className={desktop ? "ghost-btn" : undefined} disabled={state.loadingMore} onClick={() => void list.loadMore()}>
                    {state.loadingMore ? "Loading" : `Show more ${label.toLowerCase()}`}
                </button>
            ) : null}
        </div>
    );
}
