import { OverlaySheet } from "../overlays/OverlaySheet.tsx";
import type { DeleteProjectRequest } from "../commands/session-window-commands.ts";

// Says what happens to the project's sessions; the folders it lists are never touched.
export function deleteProjectBody(sessionCount: number): string {
    const folders = "Folders you added to the project are not changed.";
    if (sessionCount === 0) return folders;
    if (sessionCount === 1) {
        return `Its session moves to the system Trash, and is stopped first if it is working. ${folders}`;
    }
    return `Its ${sessionCount} sessions move to the system Trash, and any that are working are stopped first. ${folders}`;
}

export function DeleteProjectSheet({
    request,
    onCancel,
    onConfirm,
}: {
    readonly request: DeleteProjectRequest;
    readonly onCancel: () => void;
    readonly onConfirm: () => void;
}) {
    return (
        <OverlaySheet
            title={`Delete ${request.target.title}?`}
            onClose={onCancel}
            name="delete-project"
            holdFocus
            prompt
            foot={(
                <>
                    <button type="button" className="session-button" onClick={onCancel}>Cancel</button>
                    <button type="button" className="button-primary session-sheet-action" onClick={onConfirm}>Delete Project</button>
                </>
            )}
        >
            <p>{deleteProjectBody(request.target.sessionCount)}</p>
        </OverlaySheet>
    );
}
