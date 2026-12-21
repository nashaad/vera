import { afterEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";

import { DEFAULT_ARC_HOME_SETTINGS, type ArcHomeSettings } from "../../clients/ui/src/protocol/arcHomeSettings.ts";
import type { DesktopBridge } from "../../clients/ui/src/protocol/bridge.ts";
import { useHomeSettings, type HomeSettingsState } from "../../clients/ui/src/pages/arc/home/use-home-settings.ts";

const OPEN_IN_PANE: ArcHomeSettings = { ...DEFAULT_ARC_HOME_SETTINGS, openInRightPane: true };

interface Probe {
    // The latest state the hook returned, and every settings value it rendered.
    home: HomeSettingsState | undefined;
    rendered: ArcHomeSettings[];
}

interface FakeBridge {
    readonly bridge: DesktopBridge;
    readonly loads: number[];
    readonly saved: ArcHomeSettings[];
    // Resolves the pending load with the saved settings.
    finishLoad(settings: ArcHomeSettings): Promise<void>;
    failLoad(): Promise<void>;
}

const restores: Array<() => void> = [];
let root: Root | undefined;
let window: Window | undefined;

afterEach(async () => {
    if (root) await act(async () => { root?.unmount(); });
    root = undefined;
    await window?.happyDOM.close();
    window = undefined;
    for (const restore of restores.splice(0)) restore();
});

function installDom(): void {
    const dom = new Window({ url: "https://example.test/" });
    window = dom;
    const globals: Record<string, unknown> = {
        window: dom, document: dom.document, navigator: dom.navigator, HTMLElement: dom.HTMLElement, Node: dom.Node,
        Event: dom.Event, IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
        const previous = Object.getOwnPropertyDescriptor(globalThis, key);
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
        restores.push(() => {
            if (previous) Object.defineProperty(globalThis, key, previous);
            else Reflect.deleteProperty(globalThis, key);
        });
    }
}

// Each load call gets its own deferred answer, so a test decides when the saved file arrives.
function fakeBridge(initial: ArcHomeSettings = DEFAULT_ARC_HOME_SETTINGS): FakeBridge {
    const loads: number[] = [];
    const saved: ArcHomeSettings[] = [];
    const pending: Array<{ resolve(value: ArcHomeSettings): void; reject(error: Error): void }> = [];
    const bridge = {
        loadArcHomeSettings: () => {
            loads.push(loads.length + 1);
            return new Promise<ArcHomeSettings>((resolve, reject) => pending.push({ resolve, reject }));
        },
        saveArcHomeSettings: (next: ArcHomeSettings) => {
            saved.push(next);
        },
    } as unknown as DesktopBridge;
    return {
        bridge,
        loads,
        saved,
        finishLoad: async (settings) => {
            await act(async () => { pending.shift()?.resolve(settings); });
        },
        failLoad: async () => {
            await act(async () => { pending.shift()?.reject(new Error("unreadable")); });
        },
    };
}

async function mount(bridge: DesktopBridge | undefined, probe: Probe): Promise<void> {
    const { createRoot } = await import("react-dom/client");
    const container = window!.document.createElement("div");
    window!.document.body.appendChild(container);
    root = createRoot(container as unknown as HTMLElement);
    await act(async () => { root!.render(<Reader bridge={bridge} probe={probe} />); });
}

function Reader({ bridge, probe }: { bridge: DesktopBridge | undefined; probe: Probe }) {
    const home = useHomeSettings(bridge);
    probe.home = home;
    probe.rendered.push(home.settings);
    return null;
}

function newProbe(): Probe {
    return { home: undefined, rendered: [] };
}

function settingsOf(probe: Probe): ArcHomeSettings {
    if (!probe.home) throw new Error("The hook did not render.");
    return probe.home.settings;
}

test("two components on one bridge see each other's update at once", async () => {
    installDom();
    const fake = fakeBridge();
    const first = newProbe();
    await mount(fake.bridge, first);
    const second = newProbe();
    const container = window!.document.createElement("div");
    window!.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const secondRoot = createRoot(container as unknown as HTMLElement);
    await act(async () => { secondRoot.render(<Reader bridge={fake.bridge} probe={second} />); });
    await fake.finishLoad(DEFAULT_ARC_HOME_SETTINGS);
    await act(async () => { first.home!.update(OPEN_IN_PANE); });
    expect(settingsOf(second)).toEqual(OPEN_IN_PANE);
    expect(fake.saved).toEqual([OPEN_IN_PANE]);
    await act(async () => { secondRoot.unmount(); });
});

test("the bridge loads the saved settings once for every component", async () => {
    installDom();
    const fake = fakeBridge();
    const first = newProbe();
    await mount(fake.bridge, first);
    await fake.finishLoad(OPEN_IN_PANE);
    const later = newProbe();
    const { createRoot } = await import("react-dom/client");
    const container = window!.document.createElement("div");
    window!.document.body.appendChild(container);
    const laterRoot = createRoot(container as unknown as HTMLElement);
    await act(async () => { laterRoot.render(<Reader bridge={fake.bridge} probe={later} />); });
    expect(fake.loads).toEqual([1]);
    expect(settingsOf(later)).toEqual(OPEN_IN_PANE);
    await act(async () => { laterRoot.unmount(); });
});

test("a change made before the saved settings arrive survives them", async () => {
    installDom();
    const fake = fakeBridge();
    const probe = newProbe();
    await mount(fake.bridge, probe);
    await act(async () => { probe.home!.update(OPEN_IN_PANE); });
    await fake.finishLoad(DEFAULT_ARC_HOME_SETTINGS);
    expect(settingsOf(probe)).toEqual(OPEN_IN_PANE);
});

test("a failed load keeps the defaults and the next mount asks again", async () => {
    installDom();
    const fake = fakeBridge();
    const first = newProbe();
    await mount(fake.bridge, first);
    await fake.failLoad();
    expect(settingsOf(first)).toEqual(DEFAULT_ARC_HOME_SETTINGS);
    const { createRoot } = await import("react-dom/client");
    const container = window!.document.createElement("div");
    window!.document.body.appendChild(container);
    const retryRoot = createRoot(container as unknown as HTMLElement);
    const retry = newProbe();
    await act(async () => { retryRoot.render(<Reader bridge={fake.bridge} probe={retry} />); });
    expect(fake.loads).toEqual([1, 2]);
    await fake.finishLoad(OPEN_IN_PANE);
    expect(settingsOf(retry)).toEqual(OPEN_IN_PANE);
    await act(async () => { retryRoot.unmount(); });
});

test("two different bridges do not share settings", async () => {
    installDom();
    const left = fakeBridge();
    const right = fakeBridge();
    const leftProbe = newProbe();
    const rightProbe = newProbe();
    await mount(left.bridge, leftProbe);
    const { createRoot } = await import("react-dom/client");
    const container = window!.document.createElement("div");
    window!.document.body.appendChild(container);
    const rightRoot = createRoot(container as unknown as HTMLElement);
    await act(async () => { rightRoot.render(<Reader bridge={right.bridge} probe={rightProbe} />); });
    await left.finishLoad(DEFAULT_ARC_HOME_SETTINGS);
    await right.finishLoad(DEFAULT_ARC_HOME_SETTINGS);
    await act(async () => { leftProbe.home!.update(OPEN_IN_PANE); });
    expect(settingsOf(rightProbe)).toEqual(DEFAULT_ARC_HOME_SETTINGS);
    expect(right.saved).toEqual([]);
    await act(async () => { rightRoot.unmount(); });
});

test("a component mounted after the load starts from the saved value, never the defaults", async () => {
    installDom();
    const fake = fakeBridge();
    const first = newProbe();
    await mount(fake.bridge, first);
    await fake.finishLoad(OPEN_IN_PANE);
    const late = newProbe();
    const { createRoot } = await import("react-dom/client");
    const container = window!.document.createElement("div");
    window!.document.body.appendChild(container);
    const lateRoot = createRoot(container as unknown as HTMLElement);
    await act(async () => { lateRoot.render(<Reader bridge={fake.bridge} probe={late} />); });
    expect(late.rendered.every((settings) => settings.openInRightPane)).toBe(true);
    await act(async () => { lateRoot.unmount(); });
});

test("without a bridge each component keeps its own working copy and saves nothing", async () => {
    installDom();
    const solo = newProbe();
    await mount(undefined, solo);
    await act(async () => { solo.home!.update(OPEN_IN_PANE); });
    expect(settingsOf(solo)).toEqual(OPEN_IN_PANE);
});
