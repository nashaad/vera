import { expect, test } from "bun:test";

import type { DesktopEvent } from "../../clients/ui/src/protocol/bridge.ts";
import {
    INITIAL_STATE,
    bannerFor,
    reduceConnection,
    toneOf,
    type UiAction,
    type UiState,
} from "../../clients/ui/src/state/connection.ts";

const READY: DesktopEvent = {
    type: "ready",
    pid: 42,
    socketPath: "/tmp/vera.sock",
    buildId: "abcdef1234",
    home: "/tmp/home",
};

function run(...actions: UiAction[]): UiState {
    return actions.reduce(reduceConnection, INITIAL_STATE);
}

const event = (value: DesktopEvent): UiAction => ({ type: "event", event: value });

test("@core a ready host attaches and the host facts fill in from the polls", () => {
    const state = run(
        event(READY),
        { type: "identity", identity: { pid: 42, protocol_version: 7 } },
        { type: "sessions", count: 3, rows: [] },
    );
    expect(state).toMatchObject({
        phase: "attached",
        ready: { pid: 42, buildId: "abcdef1234", home: "/tmp/home" },
        identity: { protocol_version: 7 },
        sessions: 3,
    });
    expect(state.ready?.attachedAt).toBeGreaterThan(0);
    expect(bannerFor(state)).toBeUndefined();
    expect(toneOf(state)).toBe("success");
});

test("@core boot configuration warnings survive attachment and appear in the banner", () => {
    const state = run(
        event({ type: "boot_warning", detail: "host.workers: expected a number" }),
        event({ type: "boot_warning", detail: "extensions[1]: path is missing" }),
        event(READY),
        { type: "identity", identity: { pid: 42, protocol_version: 7 } },
        { type: "sessions", count: 3, rows: [] },
    );
    expect(bannerFor(state)).toMatchObject({ kind: "config", tone: "warning" });
    expect(bannerFor(state)?.detail).toContain("host.workers");
    expect(bannerFor(state)?.detail).toContain("extensions[1]");
    expect(bannerFor(state)?.detail).toContain("vera doctor --config");
    const reconnecting = reduceConnection(state, { type: "reconnecting" });
    expect(reconnecting.configWarnings).toBeUndefined();
});

test("@core each desktop boot replaces warnings across repeated reconnects", () => {
    let state = run(
        event({ type: "phase", phase: "starting" }),
        event({ type: "boot_warning", detail: "first error" }),
        event(READY),
    );
    expect(bannerFor(state)?.detail).toContain("first error");
    state = reduceConnection(state, event({ type: "phase", phase: "starting" }));
    state = reduceConnection(state, event({ type: "boot_warning", detail: "second error" }));
    state = reduceConnection(state, event(READY));
    expect(bannerFor(state)?.detail).toContain("second error");
    expect(bannerFor(state)?.detail).not.toContain("first error");
    state = reduceConnection(state, event({ type: "phase", phase: "starting" }));
    state = reduceConnection(state, event(READY));
    expect(state.configWarnings).toBeUndefined();
    expect(bannerFor(state)).toBeUndefined();
});

test("@core losing the host drops live facts, keeps the last known build and home, and offers Reconnect", () => {
    const state = run(
        event(READY),
        { type: "identity", identity: { pid: 42, protocol_version: 7 } },
        { type: "sessions", count: 3, rows: [] },
        event({ type: "disconnected", reason: "The host is not running." }),
    );
    expect(state.phase).toBe("disconnected");
    expect(state.ready?.home).toBe("/tmp/home");
    expect(state.identity).toBeUndefined();
    expect(state.sessions).toBeUndefined();
    expect(bannerFor(state)).toMatchObject({
        kind: "disconnected",
        tone: "warning",
        detail: "The host is not running.",
    });
});

test("@core a second loss report keeps the first reason", () => {
    const state = run(
        event(READY),
        { type: "lost", reason: "first" },
        { type: "lost", reason: "second" },
    );
    expect(state.failure).toBe("first");
});

test("@core a loss clears a pending question and reconnecting starts over with the old home", () => {
    const asked = run(event({ type: "question", id: "q1", text: "Restart?" }));
    expect(bannerFor(asked)).toMatchObject({ kind: "question", questionId: "q1" });
    const lost = reduceConnection(reduceConnection(asked, event(READY)), { type: "lost", reason: "x" });
    expect(lost.question).toBeUndefined();
    const again = reduceConnection(lost, { type: "reconnecting" });
    expect(again).toEqual({ phase: "starting", ready: lost.ready });
});

test("@core an answered question leaves the banner", () => {
    const state = run(
        event({ type: "question", id: "q1", text: "Restart?" }),
        { type: "answered" },
    );
    expect(state.question).toBeUndefined();
    expect(bannerFor(state)).toBeUndefined();
});

test("@core a missing install and a failed start are danger banners with their reason", () => {
    const missing = run(event({ type: "missing_cli", message: "not installed", checked: ["/a"] }));
    expect(bannerFor(missing)).toMatchObject({ kind: "missing", tone: "danger", detail: "not installed Checked: /a" });
    expect(missing.checked).toEqual(["/a"]);
    const failed = run(event({ type: "failed", message: "boom" }));
    expect(bannerFor(failed)).toMatchObject({ kind: "failed", tone: "danger", detail: "boom" });
});

test("@core a new ready event replaces the old connection's facts", () => {
    const state = run(
        event(READY),
        { type: "sessions", count: 9, rows: [] },
        event({ ...READY, pid: 43 } as DesktopEvent),
    );
    expect(state.ready?.pid).toBe(43);
    expect(state.sessions).toBeUndefined();
});

test("@core a changed installed build is a warning banner with the refusal text and no host", () => {
    const message = "The installed Vera is now build new, and this desktop app is build old. Quit and reopen Vera to continue.";
    const state = run(
        event(READY),
        event({ type: "build_changed", message, clientBuildId: "old", installedBuildId: "new" }),
    );
    expect(state.phase).toBe("outdated");
    expect(state.identity).toBeUndefined();
    expect(bannerFor(state)).toMatchObject({ kind: "outdated", tone: "warning", detail: message });
    expect(toneOf(state)).toBe("warning");
});

test("@core a restart notice shows a restarting banner while the host is still attached", () => {
    const state = run(event(READY), { type: "restarting", buildId: "build-2" });
    expect(state.phase).toBe("attached");
    expect(bannerFor(state)).toMatchObject({ kind: "restarting", tone: "info" });
    expect(bannerFor(state)?.detail).toContain("build-2");
});

test("@core the restarting banner stays through the loss, the reconnect and the boot phases", () => {
    const state = run(
        event(READY),
        { type: "restarting", buildId: "build-2" },
        { type: "lost", reason: "The host is not running." },
    );
    expect(bannerFor(state)).toMatchObject({ kind: "restarting" });
    const reconnecting = reduceConnection(state, { type: "reconnecting" });
    expect(reconnecting.phase).toBe("starting");
    expect(bannerFor(reconnecting)).toMatchObject({ kind: "restarting" });
    const waiting = reduceConnection(reconnecting, event({ type: "phase", phase: "waiting" }));
    expect(bannerFor(waiting)).toMatchObject({ kind: "restarting" });
});

test("@core the restarting banner ends when the new host is ready or the restart cannot finish", () => {
    const restarting = run(event(READY), { type: "restarting", buildId: "build-2" }, { type: "reconnecting" });
    const ready = reduceConnection(restarting, event({ ...READY, pid: 43 } as DesktopEvent));
    expect(ready.restarting).toBeUndefined();
    expect(bannerFor(ready)).toBeUndefined();
    const failed = reduceConnection(restarting, event({ type: "failed", message: "boom" }));
    expect(bannerFor(failed)).toMatchObject({ kind: "failed" });
    const outdated = reduceConnection(
        restarting,
        event({ type: "build_changed", message: "m", clientBuildId: "old", installedBuildId: "new" }),
    );
    expect(bannerFor(outdated)).toMatchObject({ kind: "outdated" });
});

test("@core a Browser find result leaves connection state unchanged", () => {
    const state = run(event(READY));
    const result = event({ type: "browser_find_count", query: "crow", current: 1, total: 2 });
    expect(reduceConnection(state, result)).toBe(state);
});

test("a restart notice with no host attached changes nothing", () => {
    expect(run({ type: "restarting", buildId: "build-2" })).toEqual(INITIAL_STATE);
});
