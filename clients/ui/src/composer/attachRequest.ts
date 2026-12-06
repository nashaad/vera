export const COMPOSER_ATTACH_EVENT = "vera:composer-attach";

export interface ComposerAttachRequest {
    readonly agentId: string;
    readonly paths: readonly string[];
}

// The title bar's Source picker hands files to the composer mounted for this session.
export function requestComposerAttach(agentId: string, paths: readonly string[]): void {
    if (typeof window === "undefined" || paths.length === 0) return;
    window.dispatchEvent(new CustomEvent<ComposerAttachRequest>(COMPOSER_ATTACH_EVENT, {
        detail: { agentId, paths },
    }));
}
