export const MESSAGE_SESSIONS_MAX_IDS = 10_000;
export const MESSAGE_SESSIONS_MAX_TEXT_BYTES = 256 * 1024;

export type MessageSessionsOrigin =
    | { readonly type: "session"; readonly session_id: string }
    | { readonly type: "work" }
    | { readonly type: "new_chat" };

export type MessageSessionResult =
    | { readonly session_id: string; readonly outcome: "queued" | "not_open" | "not_found" }
    | { readonly session_id: string; readonly outcome: "failed"; readonly reason: "queue_full" | "blocked" | "unavailable"; readonly detail: string };

export type MessageSessionsResult =
    | { readonly ok: true; readonly results: readonly MessageSessionResult[] }
    | { readonly ok: false; readonly kind: "restart_required" | "unconfirmed"; readonly reason: string };
