import { OverlaySheet } from "../overlays/OverlaySheet.tsx";

const PLUGIN_EFFECT = "Its skills, agents and tools stop loading. Vera reconnects when its running turns end.";

export function RemovePluginSheet({ name, effect = PLUGIN_EFFECT, onCancel, onConfirm }: {
    readonly name: string;
    // What stops once it is gone.
    readonly effect?: string;
    readonly onCancel: () => void;
    readonly onConfirm: () => void;
}) {
    return (
        <OverlaySheet
            title={`Remove ${name}?`}
            onClose={onCancel}
            name="remove-plugin"
            prompt
            holdFocus
            foot={(
                <>
                    <button type="button" className="session-button" data-default-action onClick={onCancel}>Cancel</button>
                    <button type="button" className="button-primary session-sheet-action plugin-remove-confirm" data-plugin-remove-confirm onClick={onConfirm}>Remove</button>
                </>
            )}
        >
            <p>{effect}</p>
        </OverlaySheet>
    );
}
