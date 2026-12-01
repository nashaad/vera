import { expect, test } from "bun:test";
import type { DesktopEvent } from "../../clients/ui/src/protocol/bridge.ts";
import { createVisibilitySource } from "../../clients/ui/src/pages/arc/visibility-source.ts";
import { createWindowShownSnapshot } from "../../clients/desktop/src/window-shown-snapshot.ts";
import type { ArcPageVisibility } from "../../clients/ui/src/pages/arc/page-controller.ts";

test("@core combines current route and retained window state", () => {
    let routeShown = true;
    const routeListeners = new Set<() => void>();
    const eventListeners = new Set<(event: DesktopEvent) => void>();
    const snapshot = createWindowShownSnapshot();
    const onEvent = (listener: (event: DesktopEvent) => void) => {
        eventListeners.add(listener);
        return () => { eventListeners.delete(listener); };
    };
    const emit = (shown: boolean): void => {
        const event: DesktopEvent = { type: "window_shown", shown };
        snapshot.record(event);
        for (const listener of eventListeners) listener(event);
    };
    const setRoute = (shown: boolean): void => {
        routeShown = shown;
        for (const listener of routeListeners) listener();
    };
    emit(true);
    const source = createVisibilitySource({
        getSnapshot: () => routeShown,
        subscribe: (listener) => {
            routeListeners.add(listener);
            return () => { routeListeners.delete(listener); };
        },
    }, { onEvent, getWindowShown: snapshot.getSnapshot }, { visibilityState: "hidden" });
    const visibility: ArcPageVisibility = source;
    expect(visibility.isVisible()).toBe(true);
    expect(source.getSnapshot()).toBe(true);
    const seen: boolean[] = [];
    const off = source.subscribe(() => seen.push(source.getSnapshot()));
    setRoute(false);
    emit(false);
    setRoute(true);
    emit(true);
    emit(true);
    expect(seen).toEqual([false, true]);
    off();
    emit(false);
    expect(seen).toEqual([false, true]);
    source.dispose();
    source.dispose();
    expect(routeListeners.size).toBe(0);
    expect(eventListeners.size).toBe(0);
});

test("@core unknown window state falls back to document visibility", () => {
    for (const state of ["visible", "hidden"] as const) {
        let listener: ((event: DesktopEvent) => void) | undefined;
        const source = createVisibilitySource({ getSnapshot: () => true, subscribe: () => () => {} }, {
            getWindowShown: () => undefined,
            onEvent: (next) => { listener = next; return () => {}; },
        }, { visibilityState: state });
        expect(source.isVisible()).toBe(state === "visible");
        listener?.({ type: "window_shown", shown: true });
        expect(source.getSnapshot()).toBe(true);
        source.dispose();
        listener?.({ type: "window_shown", shown: false });
        expect(source.getSnapshot()).toBe(true);
    }
});

test("@core document visibility changes are followed until a native window event arrives", () => {
    class VisibilityDocument extends EventTarget {
        visibilityState: DocumentVisibilityState = "hidden";
    }
    const doc = new VisibilityDocument();
    let sendWindowEvent: ((event: DesktopEvent) => void) | undefined;
    const source = createVisibilitySource({ getSnapshot: () => true, subscribe: () => () => {} }, {
        getWindowShown: () => undefined,
        onEvent: (listener) => { sendWindowEvent = listener; return () => {}; },
    }, doc);
    const seen: boolean[] = [];
    source.subscribe(() => seen.push(source.getSnapshot()));
    expect(source.isVisible()).toBe(false);
    doc.visibilityState = "visible";
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(source.isVisible()).toBe(true);
    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(source.isVisible()).toBe(false);
    sendWindowEvent?.({ type: "window_shown", shown: true });
    expect(source.isVisible()).toBe(true);
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(source.isVisible()).toBe(true);
    expect(seen).toEqual([true, false, true]);
    source.dispose();
    doc.visibilityState = "visible";
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(seen).toEqual([true, false, true]);
});

test("a window event before subscription is recovered from the latest snapshot", () => {
    const snapshot = createWindowShownSnapshot();
    snapshot.record({ type: "window_shown", shown: true });
    const source = createVisibilitySource({
        getSnapshot: () => true,
        subscribe: () => {
            snapshot.record({ type: "window_shown", shown: false });
            return () => {};
        },
    }, { getWindowShown: snapshot.getSnapshot, onEvent: () => () => {} }, { visibilityState: "visible" });
    expect(source.isVisible()).toBe(false);
    source.dispose();
});

test("a window event during subscription wins over the initial snapshot", () => {
    const source = createVisibilitySource({ getSnapshot: () => true, subscribe: () => () => {} }, {
        getWindowShown: () => true,
        onEvent: (listener) => {
            listener({ type: "window_shown", shown: false });
            return () => {};
        },
    }, { visibilityState: "visible" });
    expect(source.isVisible()).toBe(false);
    source.dispose();
});

test("@core snapshot retains only window events without replaying them", () => {
    const snapshot = createWindowShownSnapshot();
    expect(snapshot.getSnapshot()).toBeUndefined();
    snapshot.record({ type: "window_shown", shown: false });
    expect(snapshot.getSnapshot()).toBe(false);
    snapshot.record({ type: "frame", text: "payload" });
    expect(snapshot.getSnapshot()).toBe(false);
    snapshot.record({ type: "window_shown", shown: true });
    expect(snapshot.getSnapshot()).toBe(true);
});
