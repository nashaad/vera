import { expect, test } from "bun:test";
import type { UiState } from "../../clients/ui/src/state/connection.ts";
import { currentVisibility, reportHostCapability, resetEvidence, retryArcDiscovery } from "../../clients/ui/src/state/useSurfaces.ts";

const attached = (capabilities: string[]): UiState => ({ phase: "attached", identity: { capabilities, pid: 1, protocol_version: 1 } as UiState["identity"] });

test("@core arc discovery checks readiness and ignores stale connections", async () => {
    resetEvidence();
    const pending: ((value: unknown) => void)[] = [];
    const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
    Object.defineProperty(globalThis, "window", { configurable: true, writable: true, value: { veraDesktop: { arc: () => new Promise(resolve => pending.push(resolve)) } } });
    try {
        reportHostCapability(attached([]));
        expect(pending.length).toBe(0);
        reportHostCapability(attached(["arc.v1"]));
        expect(currentVisibility().arc).toBe(false);
        reportHostCapability({ phase: "disconnected" });
        reportHostCapability(attached(["arc.v1"]));
        pending[0]!({ ok: true, result: { state: "ready", account: "a", place: "b" } });
        await Promise.resolve();
        expect(currentVisibility().arc).toBe(false);
        pending[1]!({ ok: true, result: { state: "unavailable", reason: "down" } });
        await Promise.resolve();
        expect(currentVisibility().arc).toBe(false);
        retryArcDiscovery();
        pending[2]!({ ok: true, result: { state: "ready", account: "a", place: "b" } });
        await Promise.resolve();
        expect(currentVisibility().arc).toBe(true);
        reportHostCapability({ phase: "disconnected" });
        expect(currentVisibility().arc).toBe(false);
    } finally {
        if (previous === undefined) delete (globalThis as unknown as { window?: unknown }).window;
        else Object.defineProperty(globalThis, "window", previous);
        resetEvidence();
    }
    expect(Object.getOwnPropertyDescriptor(globalThis, "window")).toEqual(previous);
});
