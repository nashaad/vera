import { expect, test } from "bun:test";

import { reloadSessionCatalog } from "../../clients/ui/src/models/session-catalog-reload.ts";
import type { DesktopEvent } from "../../clients/ui/src/protocol/bridge.ts";

function setup() {
    const listeners = new Set<(event: DesktopEvent) => void>();
    let requestId = "";
    const bridge = { onEvent: (listener: (event: DesktopEvent) => void) => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
    } };
    const send = (line: string) => { requestId = JSON.parse(line).requestId; };
    const frame = (value: object) => {
        for (const listener of listeners) listener({ type: "session_frame", pane: "main", agentId: "crow", text: JSON.stringify(value) });
    };
    return { bridge, send, frame, listeners, id: () => requestId };
}

test("session catalog reload waits for its matching settings reply", async () => {
    const fixture = setup();
    let done = false;
    const result = reloadSessionCatalog(fixture.bridge, "crow", fixture.send, new AbortController().signal).then(() => { done = true; });
    expect(fixture.id()).toStartWith("desktop-models-");
    fixture.frame({ type: "model_settings", requestId: "other", settings: { model: "crow" } });
    await Promise.resolve();
    expect(done).toBe(false);
    fixture.frame({ type: "model_settings", requestId: fixture.id(), settings: { model: "crow" } });
    await result;
    expect(done).toBe(true);
    expect(fixture.listeners.size).toBe(0);
});

test("session catalog reload reports matching rejection", async () => {
    const fixture = setup();
    const result = reloadSessionCatalog(fixture.bridge, "crow", fixture.send, new AbortController().signal);
    fixture.frame({ type: "model_settings_rejected", requestId: fixture.id(), reason: "unavailable" });
    await expect(result).rejects.toThrow();
    expect(fixture.listeners.size).toBe(0);
});

test("session catalog reload cleans up on abort, send failure, disconnect and timeout", async () => {
    for (const cause of ["abort", "send", "disconnect", "timeout"] as const) {
        const fixture = setup();
        const controller = new AbortController();
        const result = reloadSessionCatalog(fixture.bridge, "crow", cause === "send" ? () => { throw new Error(); } : fixture.send, controller.signal, 5);
        if (cause === "abort") controller.abort();
        if (cause === "disconnect") for (const listener of fixture.listeners) listener({ type: "disconnected", reason: "closed" });
        await expect(result).rejects.toThrow();
        expect(fixture.listeners.size).toBe(0);
    }
});
