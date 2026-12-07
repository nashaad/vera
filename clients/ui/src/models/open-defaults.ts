export const OPEN_MODEL_DEFAULTS_EVENT = "vera-open-model-defaults";

export interface OpenModelDefaultsDetail {
    requestId: string;
}

export function openModelDefaults(from: Element, requestId: string): void {
    from.closest(".session-page")?.dispatchEvent(new CustomEvent<OpenModelDefaultsDetail>(OPEN_MODEL_DEFAULTS_EVENT, {
        detail: { requestId },
    }));
}
