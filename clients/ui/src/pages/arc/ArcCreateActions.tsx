import type { ArcCreateState } from "./create-request.ts";

export interface ArcCreateActionsProps {
    readonly kind: "task" | "project";
    readonly state: ArcCreateState;
    readonly onRefresh: (button: HTMLButtonElement) => void;
    readonly onCancel: () => void;
}

export function ArcCreateActions({ kind, state, onRefresh, onCancel }: ArcCreateActionsProps) {
    const busy = state.phase === "waiting" || state.phase === "sending";
    const blocked = busy || state.phase === "uncertain" || state.phase === "complete";
    return <>
        {state.message ? <div role="alert">
            {state.message}
            {state.phase === "uncertain" ? <button
                type="button"
                className="ghost-btn"
                disabled={state.refreshing}
                onClick={(event) => onRefresh(event.currentTarget)}
            >
                {state.refreshing ? "Refreshing..." : "Refresh"}
            </button> : null}
        </div> : null}
        <div className="arc-create-actions">
            <button type="submit" className="solid-btn" disabled={blocked}>
                {busy ? "Creating..." : `Create ${kind}`}
            </button>
            <button type="button" className="ghost-btn" disabled={state.phase === "sending"} onClick={onCancel}>
                {state.phase === "uncertain" ? "Close" : "Cancel"}
            </button>
        </div>
    </>;
}
