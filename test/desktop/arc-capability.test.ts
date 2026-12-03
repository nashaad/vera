import { afterEach, expect, test } from "bun:test";

import { HostProtocolClient } from "../../clients/ui/src/protocol/client.ts";
import { INITIAL_STATE, reduceConnection, type UiState } from "../../clients/ui/src/state/connection.ts";
import { defaultFlags } from "../../clients/ui/src/state/desktopFlags.ts";
import { resetDesktopFlags, setDesktopFlags } from "../../clients/ui/src/state/useDesktopFlags.ts";
import { currentVisibility, raiseEvidence, reportEvidence, reportHostCapability, resetEvidence } from "../../clients/ui/src/state/useSurfaces.ts";

const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");

afterEach(() => {
    if (previousWindow === undefined) delete (globalThis as unknown as { window?: unknown }).window;
    else Object.defineProperty(globalThis, "window", previousWindow);
    resetEvidence();
    resetDesktopFlags();
});

test("@core Arc Auto follows the attached host identity without clearing other evidence", async () => {
    Object.defineProperty(globalThis, "window", { configurable: true, writable: true, value: { veraDesktop: {
        arc: async () => ({ ok: true, result: { state: "ready", account: "a", place: "b" } }),
    } } });
    setDesktopFlags(defaultFlags(true));
    raiseEvidence({ sessions: 2, hostReady: true, output: true, hostFailed: true });
    reportEvidence({ plan: true });
    let state: UiState = INITIAL_STATE;
    const ready = (pid: number, home: string): void => {
        state = reduceConnection(state, { type: "event", event: { type: "ready", pid, home, buildId: null, socketPath: `${home}/socket` } });
        reportHostCapability(state);
    };
    const identity = async (pid: number, capabilities?: string[]): Promise<void> => {
        const client = new HostProtocolClient(() => {});
        const pending = client.hostIdentity();
        client.feed(`${JSON.stringify({ type: "host_identity", pid, protocol_version: 1, capabilities })}\n`);
        state = reduceConnection(state, { type: "identity", identity: await pending });
        reportHostCapability(state);
        await Promise.resolve();
    };
    ready(1, "/home/one");
    expect(currentVisibility().arc).toBe(false);
    await identity(1, ["arc.v1"]);
    expect(currentVisibility().arc).toBe(true);
    await identity(1, []);
    expect(currentVisibility().arc).toBe(false);
    await identity(1, ["arc.v1"]);
    ready(2, "/home/two");
    expect(currentVisibility().arc).toBe(false);
    await identity(2);
    expect(currentVisibility().arc).toBe(false);
    await identity(2, ["arc.v1"]);
    state = reduceConnection(state, { type: "event", event: { type: "disconnected", reason: "lost" } });
    reportHostCapability(state);
    expect(currentVisibility()).toMatchObject({ arc: false, search: true, work: true, customize: true, output: true, doctor: true, plan: true });
    setDesktopFlags({ ...defaultFlags(true), arc: "on" });
    expect(currentVisibility().arc).toBe(true);
    ready(3, "/home/one");
    await identity(3, ["arc.v1"]);
    setDesktopFlags({ ...defaultFlags(true), arc: "off" });
    expect(currentVisibility().arc).toBe(false);
});

test("@core Arc capability checks restore the window property", () => {
    expect(Object.getOwnPropertyDescriptor(globalThis, "window")).toEqual(previousWindow);
});
