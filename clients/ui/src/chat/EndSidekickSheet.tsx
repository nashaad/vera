import { OverlaySheet } from "../overlays/OverlaySheet.tsx";

export function EndSidekickSheet({ title, onCancel, onConfirm }: {
    readonly title: string;
    readonly onCancel: () => void;
    readonly onConfirm: () => void;
}) {
    return (
        <OverlaySheet
            title="End this BTW chat?"
            onClose={onCancel}
            name="end-sidekick"
            prompt
            foot={(
                <>
                    <button type="button" className="session-button" autoFocus onClick={onCancel}>Cancel</button>
                    <button type="button" className="button-primary session-sheet-action" onClick={onConfirm}>End BTW chat</button>
                </>
            )}
        >
            <p>{title} · The transcript will be moved to the Trash.</p>
        </OverlaySheet>
    );
}
