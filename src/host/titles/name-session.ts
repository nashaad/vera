import type { TurnFinishedHookPayload } from "../../sdk/hooks.ts";
import { sessionIsSubagent } from "../../store/session-store.ts";
import { normalizeSessionTitle } from "../../store/session-title.ts";
import type { AgentRegistry } from "../agent-registry.ts";
import { sessionModelAdapter } from "../agent-registry/ask.ts";
import { createFailedRequestCapture } from "../../providers/failed-request-capture.ts";
import { routedOneshot } from "../agent-registry/helpers.ts";
import { modelSelectionCleared } from "../model-catalog-settings.ts";
import { cleanTitle, TITLE_PROMPT, titleMessages, wantsTitle, type TitleMessage } from "./title-text.ts";

// Titles are a side call on the session's own model; they never reach the turn.
export function nameSessionOnFirstTurn(
    registry: AgentRegistry,
    payload: TurnFinishedHookPayload,
): void {
    if (!wantsTitle(payload)) return;
    void nameSession(registry, payload.sessionId, titleMessages(payload)).catch(
        (error: unknown) => {
            try {
                registry.options.hostLog?.({
                    type: "session_title_failed",
                    level: "warn",
                    session_id: payload.sessionId,
                    message: error instanceof Error ? error.message : String(error),
                });
            } catch {
                // A broken log sink must not surface as an unhandled rejection.
            }
        },
    );
}

export async function nameSession(
    registry: AgentRegistry,
    sessionId: string,
    messages: readonly TitleMessage[],
): Promise<void> {
    const entry = registry.agents.get(sessionId);
    if (entry === undefined
        || entry.adapter === undefined
        || entry.ephemeral
        || entry.setupFallback !== undefined
        || entry.store.hasNameEntry()
        || sessionIsSubagent(entry.store.header)
        || modelSelectionCleared(entry.modelSettings)) {
        return;
    }
    const provider = entry.modelSettings.provider ?? registry.defaultProvider;
    const model = entry.modelSettings.model;
    const capture = (
        registry.options.createFailedRequestCapture
            ?? ((id) => createFailedRequestCapture({ sessionId: id }))
    )(sessionId);
    const result = await routedOneshot(
        sessionModelAdapter(registry, entry.store, (event) => entry.events.emit(event), "ask", capture),
        {
            provider,
            model,
            systemPrompt: TITLE_PROMPT,
            sessionId,
            messages: messages.map((message) => ({ role: message.role, content: message.text })),
        },
        new AbortController().signal,
    );
    const title = normalizeSessionTitle(cleanTitle(result.text));
    if (title === undefined) return;
    await registry.setTitleIfUnnamed(sessionId, title);
}
