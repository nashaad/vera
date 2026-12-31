import { expect, mock, test } from "bun:test";

import type { ProjectPanelElectron } from "../../clients/desktop/src/project-panel/view.ts";
import { ELECTRON_EXPORTS } from "../support/electron-exports.ts";

interface FakeContents {
    readonly sent: { readonly channel: string; readonly value: unknown }[];
    readonly handlers: Map<string, ((...args: unknown[]) => void)[]>;
    readonly onceHandlers: Map<string, ((...args: unknown[]) => void)[]>;
    readonly loadCalls: string[];
    windowOpenHandler: ((details: unknown) => unknown) | undefined;
    destroyed: boolean;
    isDestroyed(): boolean;
    send(channel: string, value: unknown): void;
    setWindowOpenHandler(handler: (details: unknown) => unknown): void;
    on(event: string, handler: (...args: unknown[]) => void): void;
    once(event: string, handler: (...args: unknown[]) => void): void;
    loadFile(path: string): Promise<void>;
    close(): void;
    emit(event: string, ...args: unknown[]): void;
}

interface FakeView {
    readonly id: number;
    readonly options: unknown;
    readonly webContents: FakeContents;
    bounds: unknown;
    visible: boolean;
    setBounds(bounds: unknown): void;
    setVisible(visible: boolean): void;
}

function fakeContents(): FakeContents {
    const contents: FakeContents = {
        sent: [],
        handlers: new Map(),
        onceHandlers: new Map(),
        loadCalls: [],
        windowOpenHandler: undefined,
        destroyed: false,
        isDestroyed: () => contents.destroyed,
        send: (channel, value) => { contents.sent.push({ channel, value }); },
        setWindowOpenHandler: (handler) => { contents.windowOpenHandler = handler; },
        on: (event, handler) => {
            const list = contents.handlers.get(event) ?? [];
            list.push(handler);
            contents.handlers.set(event, list);
        },
        once: (event, handler) => {
            const list = contents.onceHandlers.get(event) ?? [];
            list.push(handler);
            contents.onceHandlers.set(event, list);
        },
        loadFile: (path) => { contents.loadCalls.push(path); return Promise.resolve(); },
        close: () => {
            if (contents.destroyed) return;
            contents.destroyed = true;
            contents.emit("destroyed");
        },
        emit: (event, ...args) => {
            for (const handler of contents.handlers.get(event) ?? []) handler(...args);
            const once = contents.onceHandlers.get(event) ?? [];
            contents.onceHandlers.delete(event);
            for (const handler of once) handler(...args);
        },
    };
    return contents;
}

const createdViews: FakeView[] = [];
let nextId = 1;

class WebContentsView {
    readonly id = nextId++;
    readonly options: unknown;
    readonly webContents: FakeContents;
    bounds: unknown = undefined;
    visible = true;
    constructor(options: unknown) {
        this.options = options;
        this.webContents = fakeContents();
        createdViews.push(this as unknown as FakeView);
    }
    setBounds(bounds: unknown): void {
        this.bounds = bounds;
    }
    setVisible(visible: boolean): void {
        this.visible = visible;
    }
}

interface FakeSession {
    readonly name: string;
    readonly requestHandler: { current: ((details: { url: string }, callback: (decision: { cancel?: boolean }) => void) => void) | undefined };
    permissionCheck: unknown;
    permissionRequest: unknown;
}

const sessions = new Map<string, FakeSession>();

function panelSession(name: string): FakeSession {
    const existing = sessions.get(name);
    if (existing !== undefined) return existing;
    const created: FakeSession = {
        name,
        requestHandler: { current: undefined },
        permissionCheck: undefined,
        permissionRequest: undefined,
    };
    sessions.set(name, created);
    return created;
}

const electronRuntime = {
    WebContentsView,
    session: {
        fromPartition: (name: string) => {
            const record = panelSession(name);
            return {
                webRequest: {
                    onBeforeRequest: (handler: FakeSession["requestHandler"]["current"]) => {
                        record.requestHandler.current = handler;
                    },
                },
                setPermissionCheckHandler: (handler: unknown) => { record.permissionCheck = handler; },
                setPermissionRequestHandler: (handler: unknown) => { record.permissionRequest = handler; },
            };
        },
    },
} as unknown as ProjectPanelElectron;

// The root install has no electron package.
mock.module("electron", () => ({ ...ELECTRON_EXPORTS, ...electronRuntime }));
const { CHANNELS } = await import("../../clients/desktop/src/channels.ts");
const { panelRequestAllowed } = await import("../../clients/desktop/src/project-panel/allow-list.ts");
const { ProjectPanelView } = await import("../../clients/desktop/src/project-panel/view.ts");

const ROOT = "/tmp/vera-panel-root";
const PAGE = `${ROOT}/panel.html`;

interface FakeWindow {
    readonly children: FakeView[];
    readonly handlers: Map<string, (() => void)[]>;
    destroyed: boolean;
    isDestroyed(): boolean;
    emit(event: string): void;
    contentView: {
        readonly children: FakeView[];
        addChildView(view: FakeView): void;
        removeChildView(view: FakeView): void;
    };
}

function fakeWindow(): FakeWindow {
    const children: FakeView[] = [];
    const handlers = new Map<string, (() => void)[]>();
    const window: FakeWindow = {
        children,
        handlers,
        destroyed: false,
        isDestroyed: () => window.destroyed,
        emit: (event) => { for (const handler of handlers.get(event) ?? []) handler(); },
        contentView: {
            children,
            addChildView: (view) => { children.push(view); },
            removeChildView: (view) => {
                const index = children.indexOf(view);
                if (index >= 0) children.splice(index, 1);
            },
        },
    };
    // `on` lives beside contentView on the real BrowserWindow.
    (window as unknown as { on: (event: string, handler: () => void) => void }).on = (event, handler) => {
        const list = handlers.get(event) ?? [];
        list.push(handler);
        handlers.set(event, list);
    };
    return window;
}

function harness(options: Partial<ConstructorParameters<typeof ProjectPanelView>[1]> = {}): { readonly window: FakeWindow; readonly panel: InstanceType<typeof ProjectPanelView> } {
    const window = fakeWindow();
    const panel = new ProjectPanelView(window as never, {
        preload: "/tmp/vera-panel-preload.cjs",
        page: PAGE,
        root: ROOT,
        partition: "vera-project-panel-test",
        electron: electronRuntime,
        ...options,
    });
    return { window, panel };
}

const bounds = { x: 10, y: 20, width: 300, height: 400 } as const;

const validSnapshot = {
    version: 1,
    project: { id: "project-1", title: "Crow chart", coordinatorId: "coord" },
    panel: "threads",
    theme: { attributes: {}, variables: {} },
    threads: [],
    context: {
        description: { saving: false, saveToken: 0 },
        folders: { status: "ready", folders: [], busy: false },
        artifacts: { available: false, rows: [] },
        roots: { rows: [], loading: false },
        files: { rows: [], page: 0, hasPreviousPage: false, hasNextPage: false, truncated: false, loading: false },
    },
};

// A page that commits in a view already inside the active window takes the keyboard from the window.
test("@core panel view joins the window only after its page has loaded", () => {
    createdViews.length = 0;
    const { window, panel } = harness();
    panel.open(bounds);
    panel.setBounds({ x: 1, y: 2, width: 3, height: 4 });
    const view = createdViews[0]!;
    expect(window.contentView.children).toHaveLength(0);
    expect(panel.isOpen).toBe(true);
    view.webContents.emit("did-finish-load");
    expect(window.contentView.children).toEqual([view]);
    expect(view.bounds).toEqual({ x: 1, y: 2, width: 3, height: 4 });
    panel.destroy();
});

test("@core panel view creates a sandboxed view with the preload and attaches it with bounds", () => {
    createdViews.length = 0;
    const { window, panel } = harness();
    expect(panel.attachedView).toBe(false);
    expect(panel.open(bounds)).toBe(true);
    expect(createdViews).toHaveLength(1);
    const view = createdViews[0]!;
    const options = view.options as { webPreferences: Record<string, unknown> };
    expect(options.webPreferences.preload).toBe("/tmp/vera-panel-preload.cjs");
    expect(options.webPreferences.contextIsolation).toBe(true);
    expect(options.webPreferences.nodeIntegration).toBe(false);
    expect(options.webPreferences.sandbox).toBe(true);
    expect(view.webContents.loadCalls).toEqual([PAGE]);
    view.webContents.emit("did-finish-load");
    expect(window.contentView.children).toContain(view);
    expect(panel.attachedView).toBe(true);
    expect(view.bounds).toEqual(bounds);
    expect(view.visible).toBe(true);
    expect(panel.currentBounds).toEqual(bounds);
    panel.destroy();
});

test("@core panel view moves bounds without reattaching and hides for overlays", () => {
    createdViews.length = 0;
    const { window, panel } = harness();
    panel.open(bounds);
    const view = createdViews[0]!;
    view.webContents.emit("did-finish-load");
    panel.setBounds({ x: 1, y: 2, width: 3, height: 4 });
    expect(view.bounds).toEqual({ x: 1, y: 2, width: 3, height: 4 });
    expect(window.contentView.children).toHaveLength(1);
    panel.hide();
    expect(view.visible).toBe(false);
    panel.setBounds({ x: 2, y: 3, width: 4, height: 5 });
    expect(view.visible).toBe(true);
    panel.destroy();
});

test("@core panel view destroy detaches, closes the renderer and is safe to repeat", () => {
    createdViews.length = 0;
    const { window, panel } = harness();
    panel.open(bounds);
    const view = createdViews[0]!;
    view.webContents.emit("did-finish-load");
    panel.destroy();
    expect(window.contentView.children).toHaveLength(0);
    expect(view.webContents.isDestroyed()).toBe(true);
    expect(panel.attachedView).toBe(false);
    expect(panel.owns(view.webContents as never)).toBe(false);
    expect(() => panel.destroy()).not.toThrow();
});

test("@core panel view destroys itself when its window closes", () => {
    createdViews.length = 0;
    const { window, panel } = harness();
    panel.open(bounds);
    const view = createdViews[0]!;
    view.webContents.emit("did-finish-load");
    window.emit("closed");
    expect(view.webContents.isDestroyed()).toBe(true);
    expect(window.contentView.children).toHaveLength(0);
    expect(panel.attachedView).toBe(false);
});

test("@core panel view refuses to open once its window is destroyed", () => {
    createdViews.length = 0;
    const { window, panel } = harness();
    window.destroyed = true;
    expect(panel.open(bounds)).toBe(false);
    expect(createdViews).toHaveLength(0);
});

test("@core panel session cancels requests outside the panel build folder", () => {
    harness();
    const record = sessions.get("vera-project-panel-test")!;
    const request = record.requestHandler.current;
    expect(request).toBeDefined();
    const decide = (url: string): { cancel?: boolean } => {
        let decision: { cancel?: boolean } = {};
        request!({ url }, (value) => { decision = value; });
        return decision;
    };
    expect(decide(`file://${PAGE}`)).toEqual({ cancel: false });
    expect(decide(`file://${ROOT}/chunks/app.js`)).toEqual({ cancel: false });
    expect(decide(`file://${ROOT}-evil/panel.html`)).toEqual({ cancel: true });
    expect(decide("file:///etc/passwd")).toEqual({ cancel: true });
    expect(decide("https://example.test/panel.js")).toEqual({ cancel: true });
    expect(record.permissionCheck).toBeDefined();
    expect(record.permissionRequest).toBeDefined();
});

test("@core panel view blocks navigation away from its build folder", () => {
    createdViews.length = 0;
    const { panel } = harness();
    panel.open(bounds);
    const contents = createdViews[0]!.webContents;
    const navigate = contents.handlers.get("will-navigate")![0]!;
    const outside = { prevented: false, preventDefault() { this.prevented = true; } };
    navigate(outside, "https://example.test/");
    expect(outside.prevented).toBe(true);
    const inside = { prevented: false, preventDefault() { this.prevented = true; } };
    navigate(inside, `file://${PAGE}`);
    expect(inside.prevented).toBe(false);
    panel.destroy();
});

test("@core panel view only sends a parsed snapshot, buffering it until the page loads", () => {
    createdViews.length = 0;
    const { panel } = harness();
    panel.open(bounds);
    const contents = createdViews[0]!.webContents;
    expect(panel.sendSnapshot({ version: 99 })).toBe(false);
    expect(panel.sendSnapshot(validSnapshot)).toBe(true);
    expect(contents.sent).toHaveLength(0);
    contents.emit("did-finish-load");
    expect(contents.sent).toHaveLength(1);
    expect(contents.sent[0]!.channel).toBe(CHANNELS.projectPanelSnapshot);
    expect(contents.sent[0]!.value).toMatchObject({ project: { id: "project-1" } });
    panel.sendSnapshot(validSnapshot);
    expect(contents.sent).toHaveLength(2);
    panel.destroy();
});

test("@core panel view accepts messages only from its own main frame", () => {
    createdViews.length = 0;
    const { panel } = harness();
    panel.open(bounds);
    const contents = createdViews[0]!.webContents;
    expect(panel.acceptsCommand(contents as never, true)).toBe(true);
    expect(panel.acceptsCommand(contents as never, false)).toBe(false);
    const foreign = fakeContents();
    expect(panel.acceptsCommand(foreign as never, true)).toBe(false);
    contents.destroyed = true;
    expect(panel.acceptsCommand(contents as never, true)).toBe(false);
    panel.destroy();
});

test("@core panel view resends the buffered snapshot when the page asks after loading", () => {
    createdViews.length = 0;
    const { panel } = harness();
    panel.open(bounds);
    const contents = createdViews[0]!.webContents;
    panel.sendSnapshot(validSnapshot);
    panel.resend();
    expect(contents.sent).toHaveLength(0);
    contents.emit("did-finish-load");
    expect(contents.sent).toHaveLength(1);
    panel.resend();
    expect(contents.sent).toHaveLength(2);
    panel.destroy();
    panel.resend();
    expect(contents.sent).toHaveLength(2);
});

test("@core panel view reports a failed main-frame load and destroys the view", () => {
    createdViews.length = 0;
    const failures: string[] = [];
    const { panel } = harness({ onFailed: (reason) => failures.push(reason) });
    panel.open(bounds);
    const view = createdViews[0]!;
    const contents = view.webContents;
    // Aborted loads and subframes are not failures of the panel itself.
    contents.emit("did-fail-load", {}, -3, "ERR_ABORTED", `file://${PAGE}`, true);
    contents.emit("did-fail-load", {}, -6, "ERR_FILE_NOT_FOUND", `file://${PAGE}`, false);
    expect(failures).toEqual([]);
    contents.emit("did-fail-load", {}, -6, "ERR_FILE_NOT_FOUND", `file://${PAGE}`, true);
    expect(failures).toEqual(["ERR_FILE_NOT_FOUND (-6)"]);
    expect(panel.attachedView).toBe(false);
    expect(view.webContents.isDestroyed()).toBe(true);
});

test("@core panel view reports a crashed renderer and destroys the view", () => {
    createdViews.length = 0;
    const failures: string[] = [];
    const { panel } = harness({ onFailed: (reason) => failures.push(reason) });
    panel.open(bounds);
    const view = createdViews[0]!;
    view.webContents.emit("render-process-gone", {}, { reason: "crashed" });
    expect(failures).toEqual(["crashed"]);
    expect(panel.attachedView).toBe(false);
    expect(view.webContents.isDestroyed()).toBe(true);
});

test("@core panel view forwards a window shortcut pressed while the panel has focus", () => {
    createdViews.length = 0;
    const forwarded: { command: string; source: unknown }[] = [];
    const { panel } = harness({ forwardShortcut: (command, source) => forwarded.push({ command, source }) });
    panel.open(bounds);
    const contents = createdViews[0]!.webContents;
    const key = contents.handlers.get("before-input-event")![0]!;
    const mac = process.platform === "darwin";
    const input = { type: "keyDown", code: "KeyK", alt: false, shift: false, control: !mac, meta: mac, isAutoRepeat: false };
    const event = { prevented: false, preventDefault() { this.prevented = true; } };
    key(event, input);
    expect(event.prevented).toBe(true);
    expect(forwarded).toEqual([{ command: "palette.commands", source: contents }]);
    const plain = { prevented: false, preventDefault() { this.prevented = true; } };
    key(plain, { ...input, code: "KeyA" });
    expect(plain.prevented).toBe(false);
    expect(forwarded).toHaveLength(1);
    panel.destroy();
});

test("@core panel allow-list admits only files under its root", () => {
    expect(panelRequestAllowed(`file://${PAGE}`, ROOT)).toBe(true);
    expect(panelRequestAllowed(`file://${ROOT}/chunks/x.js`, ROOT)).toBe(true);
    expect(panelRequestAllowed(`file://${ROOT}/../escape.js`, ROOT)).toBe(false);
    expect(panelRequestAllowed(`file://${ROOT}-evil/x.js`, ROOT)).toBe(false);
    expect(panelRequestAllowed("https://example.test/", ROOT)).toBe(false);
    expect(panelRequestAllowed("data:text/html,hi", ROOT)).toBe(false);
    expect(panelRequestAllowed("not a url", ROOT)).toBe(false);
});

test("@core panel view forwards Cmd/Ctrl+1..9, which the window's own page handles", () => {
    createdViews.length = 0;
    const forwarded: string[] = [];
    const { panel } = harness({ forwardShortcut: (command) => forwarded.push(command) });
    panel.open(bounds);
    const key = createdViews[0]!.webContents.handlers.get("before-input-event")![0]!;
    const mac = process.platform === "darwin";
    const input = { type: "keyDown", code: "Digit3", alt: false, shift: false, control: !mac, meta: mac, isAutoRepeat: false };
    key({ preventDefault() {} }, input);
    expect(forwarded).toEqual(["go.session.3"]);
    panel.destroy();
});

test("@core panel view reports focus and the primary modifier going down and up", () => {
    createdViews.length = 0;
    const held: boolean[] = [];
    let focused = 0;
    const { panel } = harness({ onPrimaryModifier: (down) => held.push(down), onFocus: () => focused++ });
    panel.open(bounds);
    const handlers = createdViews[0]!.webContents.handlers;
    handlers.get("focus")![0]!();
    expect(focused).toBe(1);
    const key = handlers.get("before-input-event")![0]!;
    const name = process.platform === "darwin" ? "Meta" : "Control";
    const event = { prevented: false, preventDefault() { this.prevented = true; } };
    key(event, { type: "keyDown", key: name, code: `${name}Left` });
    key(event, { type: "keyUp", key: name, code: `${name}Left` });
    key(event, { type: "keyDown", key: "Shift", code: "ShiftLeft" });
    expect(held).toEqual([true, false]);
    expect(event.prevented).toBe(false);
    panel.destroy();
});
