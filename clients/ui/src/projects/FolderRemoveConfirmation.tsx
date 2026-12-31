import { useRef } from "react";

import { shortenPath } from "../components/homePath.ts";
import { useDefaultAction } from "../overlays/useDefaultAction.ts";

export interface FolderRemoveConfirmationProps {
    readonly path: string;
    readonly message: string;
    readonly busy: boolean;
    readonly onCancel: () => void;
    readonly onConfirm: () => void;
}

export function FolderRemoveConfirmation({ path, message, busy, onCancel, onConfirm }: FolderRemoveConfirmationProps) {
    const dialog = useRef<HTMLDivElement>(null);
    useDefaultAction(dialog);
    return <div ref={dialog} className="project-folder-confirm" role="alertdialog" aria-label={`Remove ${shortenPath(path)}`}
        onKeyDown={(event) => {
            if (event.key !== "Escape" || busy) return;
            event.preventDefault();
            event.stopPropagation();
            onCancel();
        }}>
        <p>{message}</p>
        <div className="project-folder-confirm-actions">
            <button type="button" className="ghost-btn" disabled={busy} onClick={onCancel}>Cancel</button>
            <button type="button" className="ghost-btn project-folder-confirm-remove" data-default-action disabled={busy}
                onClick={onConfirm}>
                {busy ? "Removing..." : "Remove"}
            </button>
        </div>
    </div>;
}
