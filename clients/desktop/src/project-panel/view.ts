import * as electron from "electron";
import type { BrowserWindow, WebContents } from "electron";

import { parseProjectPanelSnapshot, type ProjectPanelBounds, type ProjectPanelSnapshot } from "../../../ui/src/projects/panel-protocol.ts";
import { CHANNELS } from "../channels.ts";
import { isPrimaryModifierKey, SESSION_SHORTCUTS, shortcutCommand } from "../shortcuts.ts";
import { panelRequestAllowed } from "./allow-list.ts";

export interface ProjectPanelElectron {
    readonly session: typeof electron.session;
    readonly WebContentsView: typeof electron.WebContentsView;
}

export interface ProjectPanelViewOptions {
    readonly preload: string;
    readonly page: string;
    // The only folder the panel session may load files from.
    readonly root: string;
    readonly partition: string;
    // The page failed to load or its renderer crashed; the window shows the in-window panel instead.
    readonly onFailed?: (reason: string) => void;
    // A shortcut pressed while the panel has focus, forwarded to the main window's handler.
    readonly forwardShortcut?: (command: string, source: WebContents, input: electron.Input) => void;
    // Cmd (Ctrl) went down or up while the panel has focus.
    readonly onPrimaryModifier?: (down: boolean) => void;
    // The panel took the keyboard, by a click or a key pressed in it.
    readonly onFocus?: () => void;
    // Injected by tests. Bun keeps one module mock for the whole run, so a test that fakes the
    // electron module here would change what every later test file imports.
    readonly electron?: ProjectPanelElectron;
}

// Owns one WebContentsView for the project panel. Closing destroys it so the renderer process
// exits; hiding only takes it off screen for overlays.
// The view joins the window only after its page has loaded: Electron focuses a view whose page
// commits while it belongs to the active window, which would take the keyboard from the window.
export class ProjectPanelView {
    private view: electron.WebContentsView | undefined;
    private attached = false;
    private loaded = false;
    private bounds: ProjectPanelBounds | undefined;
    private latest: ProjectPanelSnapshot | undefined;
    private readonly closed: () => void;
    private readonly runtime: ProjectPanelElectron;

    constructor(private readonly window: BrowserWindow, private readonly options: ProjectPanelViewOptions) {
        this.runtime = options.electron ?? { session: electron.session, WebContentsView: electron.WebContentsView };
        this.closed = () => this.destroy();
        this.window.on("closed", this.closed);
        this.installSession();
    }

    private installSession(): void {
        const panel = this.runtime.session.fromPartition(this.options.partition);
        panel.webRequest.onBeforeRequest((details, callback) => {
            callback({ cancel: !panelRequestAllowed(details.url, this.options.root) });
        });
        panel.setPermissionCheckHandler(() => false);
        panel.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    }

    private ensureView(): electron.WebContentsView {
        const current = this.view;
        if (current !== undefined && !current.webContents.isDestroyed()) return current;
        const view = new this.runtime.WebContentsView({
            webPreferences: {
                session: this.runtime.session.fromPartition(this.options.partition),
                preload: this.options.preload,
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: true,
            },
        });
        const contents = view.webContents;
        contents.setWindowOpenHandler(() => ({ action: "deny" }));
        const failed = (reason: string): void => {
            if (this.view !== view) return;
            this.destroy();
            this.options.onFailed?.(reason);
        };
        contents.on("focus", () => this.options.onFocus?.());
        // The panel page answers none of the window's shortcuts itself, so keys reach the window.
        contents.on("before-input-event", (event, input) => {
            if (isPrimaryModifierKey(input.key, process.platform)) {
                this.options.onPrimaryModifier?.(input.type === "keyDown");
                return;
            }
            // The window's page handles Cmd/Ctrl+1..9 itself, so here they are forwarded too.
            const command = shortcutCommand(input, process.platform)
                ?? shortcutCommand(input, process.platform, SESSION_SHORTCUTS);
            if (command === undefined || this.options.forwardShortcut === undefined) return;
            event.preventDefault();
            this.options.onFocus?.();
            this.options.forwardShortcut(command, contents, input);
        });
        contents.on("did-fail-load", (_event, code, description, _url, isMainFrame) => {
            if (!isMainFrame || code === -3) return;
            failed(`${description} (${code})`);
        });
        contents.on("render-process-gone", (_event, details) => {
            failed(details.reason);
        });
        contents.on("will-navigate", (event, url) => {
            if (!panelRequestAllowed(url, this.options.root)) event.preventDefault();
        });
        contents.on("will-redirect", (event, url) => {
            if (!panelRequestAllowed(url, this.options.root)) event.preventDefault();
        });
        contents.on("did-finish-load", () => {
            if (this.view !== view) return;
            this.loaded = true;
            this.attach(view);
            const latest = this.latest;
            if (latest !== undefined) contents.send(CHANNELS.projectPanelSnapshot, latest);
        });
        contents.once("destroyed", () => {
            if (this.view === view) {
                this.view = undefined;
                this.attached = false;
                this.loaded = false;
            }
        });
        this.view = view;
        this.loaded = false;
        void contents.loadFile(this.options.page).catch(() => undefined);
        return view;
    }

    open(bounds: ProjectPanelBounds): boolean {
        if (this.window.isDestroyed()) return false;
        const view = this.ensureView();
        this.bounds = bounds;
        view.setBounds(bounds);
        view.setVisible(true);
        if (this.loaded) this.attach(view);
        return true;
    }

    private attach(view: electron.WebContentsView): void {
        if (this.attached) return;
        this.window.contentView.addChildView(view);
        this.attached = true;
    }

    setBounds(bounds: ProjectPanelBounds): void {
        this.bounds = bounds;
        const view = this.view;
        if (view === undefined || view.webContents.isDestroyed()) return;
        view.setBounds(bounds);
        // Bounds only arrive while the panel should be on screen, which is how it comes back after
        // an overlay hid it.
        view.setVisible(true);
    }

    hide(): void {
        const view = this.view;
        if (view !== undefined && !view.webContents.isDestroyed()) view.setVisible(false);
    }

    destroy(): void {
        const view = this.view;
        if (view === undefined) return;
        this.view = undefined;
        this.loaded = false;
        this.latest = undefined;
        if (this.attached) {
            this.attached = false;
            try {
                this.window.contentView.removeChildView(view);
            } catch {
                // The window may already have torn down its content view.
            }
        }
        if (!view.webContents.isDestroyed()) view.webContents.close();
    }

    owns(contents: WebContents): boolean {
        return this.view !== undefined && !contents.isDestroyed() && this.view.webContents === contents;
    }

    // Messages are accepted only from this view's own webContents, and only on its main frame.
    acceptsCommand(contents: WebContents, mainFrame: boolean): boolean {
        return mainFrame && this.owns(contents);
    }

    // True from open until destroy, including while the page is still loading.
    get isOpen(): boolean {
        return this.view !== undefined;
    }

    get attachedView(): boolean {
        return this.attached;
    }

    get currentBounds(): ProjectPanelBounds | undefined {
        return this.bounds;
    }

    sendSnapshot(value: unknown): boolean {
        const snapshot = parseProjectPanelSnapshot(value);
        if (snapshot === undefined) return false;
        this.latest = snapshot;
        const view = this.view;
        if (view === undefined || !this.loaded || view.webContents.isDestroyed()) return true;
        view.webContents.send(CHANNELS.projectPanelSnapshot, snapshot);
        return true;
    }

    // The page registers its listener after did-finish-load, so it asks for the snapshot it may have missed.
    resend(): void {
        const view = this.view;
        const latest = this.latest;
        if (latest === undefined || view === undefined || !this.loaded || view.webContents.isDestroyed()) return;
        view.webContents.send(CHANNELS.projectPanelSnapshot, latest);
    }
}
