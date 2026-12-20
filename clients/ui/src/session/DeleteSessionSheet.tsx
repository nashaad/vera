import { OverlaySheet } from "../overlays/OverlaySheet.tsx";
import type { DeleteSessionRequest } from "../commands/session-window-commands.ts";
import { WarningIcon } from "../components/Icons.tsx";

// A busy sheet warns before stopping a turn; any other delete needs only the first confirmation.
export function deleteSessionBody(busy: boolean): string {
    return busy
        ? "The conversation is still working. Moving it to the Trash stops it first."
        : "The conversation and its saved images can be recovered from the system Trash.";
}

export function deleteSessionAction(busy: boolean): string {
    return busy ? "Stop and move to Trash" : "Move to Trash";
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
                        {deleteSessionAction(request.busy)}
                    </button>
                </>
            )}
        >
            <p>{deleteSessionBody(request.busy)}</p>
        </OverlaySheet>
    );
}
