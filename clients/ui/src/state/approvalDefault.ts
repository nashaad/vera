import type { UiState } from "./connection.ts";

export function approvalDefaultLabel(state: UiState): string {
    if (state.phase === "starting" || state.phase === "waiting") return "Loading…";
    if (state.phase !== "attached" || state.identityFailed === true) return "Unavailable";
    if (state.identity === undefined) return "Loading…";
    const mode = state.identity.approval_default;
    if (mode === undefined) return "Unavailable";
    switch (mode) {
        case "auto": return "Auto";
        case "ask": return "Ask";
        case "readonly": return "Read only";
        case "full_access": return "Full access";
        default: return mode;
    }
}
