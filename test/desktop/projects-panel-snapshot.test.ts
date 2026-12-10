import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, createElement } from "react";

import { parseProjectPanelSnapshot, type ProjectPanelSnapshot } from "../../clients/ui/src/projects/panel-protocol.ts";
import {
    buildProjectPanelSnapshot,
    createProjectPanelSender,
    readProjectPanelTheme,
    useProjectPanelSnapshot,
    type ProjectPanelModel,
} from "../../clients/ui/src/projects/panel-snapshot.ts";

function model(): ProjectPanelModel {
    return {
        project: { id: "project-1", title: "Crow chart", coordinatorId: "coord" },
        panel: "context",
        threads: [{ id: "working", title: "Working", threads: [{ id: "t1", name: "Fix", summary: "", group: "working", unread: false, resolved: false }] }],
        context: {
            description: { text: "## Goals", version: "v1", saving: false, saveToken: 0 },
            folders: { status: "ready", folders: ["/tmp/crow"], busy: false },
            artifacts: { available: false, rows: [] },
            roots: { rows: [{ name: "web", path: "/tmp/crow/web", kind: "folder" }], loading: false },
            files: { rows: [], page: 0, hasPreviousPage: false, hasNextPage: false, truncated: false, loading: false },
        },
    };
}

test("@core panel snapshot builder produces a snapshot the panel parser accepts", () => {
    const snapshot = buildProjectPanelSnapshot(model(), { attributes: { "data-theme": "dark" }, variables: { "--bg": "#111" } });
    expect(snapshot).toMatchObject({ version: 1, panel: "context", project: { id: "project-1" } });
    expect(parseProjectPanelSnapshot(snapshot)).toEqual(snapshot);
});

test("@core panel theme reader takes the root attributes and inline custom properties", () => {
    const root = {
        getAttribute(name: string) {
            if (name === "data-theme") return "dark";
            if (name === "data-color-scheme") return "dark";
            if (name === "data-density") return "compact";
            if (name === "data-reduce-motion") return "true";
            return null;
        },
        style: {
            length: 3,
            item(index: number) {
                return ["--bg", "--fg", "color"][index] ?? "";
            },
            getPropertyValue(name: string) {
                return name === "--bg" ? "#111111" : name === "--fg" ? " #eeeeee " : "red";
            },
        },
    } as unknown as HTMLElement;
    const previous = globalThis.getComputedStyle;
    globalThis.getComputedStyle = (() => ({ getPropertyValue: () => "dark" })) as unknown as typeof getComputedStyle;
    try {
        expect(readProjectPanelTheme(root)).toEqual({
            attributes: {
                "data-theme": "dark", "data-color-scheme": "dark", "data-density": "compact",
                "data-reduce-motion": "true", "color-scheme": "dark",
            },
            variables: { "--bg": "#111111", "--fg": "#eeeeee" },
        });
    } finally {
        globalThis.getComputedStyle = previous;
    }
});

test("@core panel sender coalesces pushes to one send per frame and sends the last", () => {
    const sent: ProjectPanelSnapshot[] = [];
    let frame: (() => void) | undefined;
    let cancelled = 0;
    const sender = createProjectPanelSender(
        (snapshot) => sent.push(snapshot),
        (callback) => { frame = callback; return 7; },
        () => { cancelled += 1; },
    );
    const first = buildProjectPanelSnapshot(model(), { attributes: {}, variables: {} });
    const second: ProjectPanelSnapshot = { ...first, panel: "threads" };
    const third: ProjectPanelSnapshot = { ...first, panel: "context" };
    sender.push(first);
    sender.push(second);
    expect(sent).toHaveLength(0);
    frame!();
    expect(sent).toEqual([second]);

    sender.push(third);
    frame!();
    expect(sent).toEqual([second, third]);

    sender.push(first);
    sender.dispose();
    expect(cancelled).toBe(1);
    frame!();
    expect(sent).toEqual([second, third]);
});

test("@core panel snapshot hook sends one coalesced snapshot through the bridge", async () => {
    const window = new Window({ url: "https://example.test" });
    const globals: Record<string, unknown> = {
        window,
        document: window.document,
        navigator: window.navigator,
        HTMLElement: window.HTMLElement,
        Node: window.Node,
        MutationObserver: window.MutationObserver,
        getComputedStyle: window.getComputedStyle.bind(window),
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const sent: { readonly command: string; readonly value: unknown }[] = [];
    (window as unknown as { veraDesktop: unknown }).veraDesktop = {
        projectPanel: (command: string, value: unknown) => { sent.push({ command, value }); },
    };
    let frame: (() => void) | undefined;
    const previousRaf = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = ((callback: () => void) => { frame = callback; return 1; }) as typeof requestAnimationFrame;
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const Probe = ({ model }: { readonly model: ProjectPanelModel }) => { useProjectPanelSnapshot(model); return null; };
    try {
        await act(async () => { root.render(createElement(Probe, { model: model() })); });
        expect(sent).toHaveLength(0);
        await act(async () => { frame!(); });
        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({ command: "snapshot", value: { version: 1, project: { id: "project-1" } } });

        // The theme store rewrites the root while the model stays the same; the new values go down.
        await act(async () => {
            window.document.documentElement.setAttribute("data-theme", "light");
            window.document.documentElement.style.setProperty("--bg", "#eeeeee");
            await Promise.resolve();
        });
        await act(async () => { frame!(); });
        expect(sent).toHaveLength(2);
        expect(sent[1]).toMatchObject({ value: { theme: { attributes: { "data-theme": "light" }, variables: { "--bg": "#eeeeee" } } } });
    } finally {
        await act(async () => { root.unmount(); });
        globalThis.requestAnimationFrame = previousRaf;
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor === undefined) Reflect.deleteProperty(globalThis, key);
            else Object.defineProperty(globalThis, key, descriptor);
        }
    }
});
