export const COMPOSER_PICK_EVENT = "vera:composer-pick";

export interface ComposerPickRequest {
    readonly agentId: string;
}

// The overview asks the composer mounted for this session to open its own picker,
// so whatever it picks joins the draft instead of being handed to nothing.
export function requestComposerPick(agentId: string): void {
    if (typeof window === "undefined") return;
    window.dispatchEvent(new CustomEvent<ComposerPickRequest>(COMPOSER_PICK_EVENT, {
        detail: { agentId },
    }));
}
