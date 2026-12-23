import { OverlaySheet } from "../overlays/OverlaySheet.tsx";

export function RemovePluginSheet({ name, onCancel, onConfirm }: {
    readonly name: string;
    readonly onCancel: () => void;
    readonly onConfirm: () => void;
}) {
    return (
        <OverlaySheet
            title={`Remove ${name}?`}
            onClose={onCancel}
            name="remove-plugin"
            prompt
            foot={(
                <>
                    <button type="button" className="session-button" onClick={onCancel}>Cancel</button>
                    <button type="button" className="button-primary session-sheet-action" data-plugin-remove-confirm onClick={onConfirm}>Remove</button>
                </>
            )}
        >
            <p>Its skills, agents and tools stop loading. Vera reconnects when its running turns end.</p>
        </OverlaySheet>
    );
}
