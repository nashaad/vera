import { OverlaySheet } from "../overlays/OverlaySheet.tsx";
import type { DeleteSessionRequest } from "../commands/session-window-commands.ts";
import { WarningIcon } from "../components/Icons.tsx";

// The host refuses a session that is working or open in a window. Both refusals are
// answered by the same confirmation, with the wording that matches what stopping costs.
export function deleteSessionBody(busy: boolean, working: boolean): string {
    if (!busy) return "The conversation and its saved images can be recovered from the system Trash.";
    return working
        ? "The conversation is still working. Moving it to the Trash stops it first."
        : "The conversation is open in Vera and still in use. Moving it to the Trash closes it first.";
}

export function deleteSessionAction(busy: boolean, working: boolean): string {
    if (!busy) return "Move to Trash";
    return working ? "Stop and move to Trash" : "Close and move to Trash";
}

export function DeleteSessionSheet({
    request,
    onCancel,
    onConfirm,
}: {
    readonly request: DeleteSessionRequest;
    readonly onCancel: () => void;
    readonly onConfirm: () => void;
}) {
    const working = request.target.working === true;
    return (
        <OverlaySheet
            title={`Move ${request.target.title} to Trash?`}
            Icon={request.busy ? WarningIcon : undefined}
            onClose={onCancel}
            name="delete-session"
            prompt
            foot={(
                <>
                    <button type="button" className="session-button" onClick={onCancel}>Cancel</button>
                    <button type="button" className="button-primary session-sheet-action" onClick={onConfirm}>
                        {deleteSessionAction(request.busy, working)}
                    </button>
                </>
            )}
        >
            <p>{deleteSessionBody(request.busy, working)}</p>
        </OverlaySheet>
    );
}
