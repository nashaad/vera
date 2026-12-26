import { button } from "./discovery-dom.ts";
import type { VeraPageDesktopContext, VeraPageOpenQuery } from "../../../src/sdk/page-context.ts";
import { Discovery } from "./discovery.ts";
import { checkReveal, NOTE_LINK_CHANNEL, NOTE_SHORTCUT_CHANNEL, NOTE_TAGS_CHANNEL, NOTE_WIDTH_CHANNEL, NotesApi, NotesApiError, type NoteLinkOpen, type NoteLinkReveal, type NoteReveal } from "./api.ts";
import { Backlinks } from "./backlinks.ts";
import type { DraftFrame, TabEditorWindow } from "./tab-document.ts";
import { CONTEXT_ITEM_SIZE_LIMIT } from "../../../src/attachments/file-limits.ts";
import { NotesHome } from "./notes-home.ts";
import { MAX_TABS, NEW_TAB_TITLE, NoteTabs } from "./note-tabs.ts";
import { NoteTitle } from "./note-title.ts";
import { installStyle } from "./styles.ts";
import {
    MAX_NOTES_SESSION_CHARS, MAX_NOTE_ID_LENGTH, MAX_SESSION_TITLE_LENGTH,
    NOTES_PLACEMENT_CHANNEL, NOTES_SELECTION_CHANNEL, NOTES_SESSION_CHANNEL, NOTES_SHOWN_CHANNEL,
    validNoteId, validNotesSession,
    type NotesSelectionRequest, type NotesSelectionValue,
    type NotesSessionRequest, type NotesSessionState, type NotesSessionValue,
} from "../desktop-placement.ts";

interface Context {
    readonly api: string;
    readonly desktop: VeraPageDesktopContext;
}

const ACTIVE_NOTE_KEY = "vera.notes.active-note";
const SESSION_KEY = "vera.notes.session";

interface NotesFrame {
    readonly id: string;
    readonly center: boolean;
}

interface RememberedNote {
    readonly id: string | undefined;
    readonly frame: string;
}

function notesFrame(name: string): NotesFrame | undefined {
    const match = /^(pane-context-[a-z0-9-]{1,64})-notes-(center|pane)$/i.exec(name);
    return match === null ? undefined : { id: match[1]!, center: match[2] === "center" };
}

function readActiveNote(): RememberedNote | undefined {
    try {
        const stored = window.sessionStorage.getItem(ACTIVE_NOTE_KEY);
        if (!stored || stored.length > 2048) return undefined;
        const value: unknown = JSON.parse(stored);
        if (value === null || typeof value !== "object") return undefined;
        const { id, frame } = value as Record<string, unknown>;
        if (typeof frame !== "string" || frame.length > 128) return undefined;
        if (id === null) return { id: undefined, frame };
        return typeof id === "string" && id.length > 0 && id.length <= MAX_NOTE_ID_LENGTH ? { id, frame } : undefined;
    } catch {
        return undefined;
    }
}

function writeActiveNote(frame: string, id: string | undefined, claim: boolean): boolean {
    try {
        const current = readActiveNote();
        if (!claim && current !== undefined && current.frame !== frame) return false;
        const selected = validNoteId(id) ? id : null;
        window.sessionStorage.setItem(ACTIVE_NOTE_KEY, JSON.stringify({ id: selected, frame }));
    } catch {}
    return true;
}

function clearOwnedNote(frame: string): boolean {
    if (readActiveNote()?.frame !== frame) return false;
    try { window.sessionStorage.removeItem(ACTIVE_NOTE_KEY); } catch {}
    return true;
}

interface RememberedSession {
    readonly frame: string;
    readonly state: NotesSessionState | null;
}

function sessionStorageKey(frame: string): string {
    return `${SESSION_KEY}:${frame}`;
}

function readStoredSession(frame: string): RememberedSession | undefined {
    try {
        const stored = window.sessionStorage.getItem(sessionStorageKey(frame));
        if (!stored || stored.length > MAX_NOTES_SESSION_CHARS) return undefined;
        const value: unknown = JSON.parse(stored);
        if (value === null || typeof value !== "object") return undefined;
        const { frame: storedFrame, state } = value as Record<string, unknown>;
        if (typeof storedFrame !== "string" || storedFrame.length > 128) return undefined;
        if (state === null) return { frame: storedFrame, state: null };
        const checked = validNotesSession(state);
        return checked ? { frame: storedFrame, state: checked } : undefined;
    } catch {
        return undefined;
    }
}

function writeStoredSession(frame: string, state: NotesSessionState): boolean {
    try {
        const serialized = JSON.stringify({ frame, state });
        if (serialized.length > MAX_NOTES_SESSION_CHARS) return false;
        window.sessionStorage.setItem(sessionStorageKey(frame), serialized);
        return true;
    } catch {
        return false;
    }
}

function clearOwnedSession(frame: string): boolean {
    if (readStoredSession(frame)?.frame !== frame) return false;
    try { window.sessionStorage.removeItem(sessionStorageKey(frame)); } catch {}
    return true;
}

export function mount(root: HTMLElement, context: Context): () => void {
    installStyle();
    const page = new NotesPage(root, new NotesApi(context.api), context.desktop);
    page.start();
    return () => page.stop();
}

function isNewNoteShortcut(event: KeyboardEvent): boolean {
    if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.altKey) return false;
    return event.code === "KeyN" || event.key.toLowerCase() === "n";
}

class NoteUnavailableError extends Error {
    constructor() {
        super("This note is no longer available. Choose another note or create one.");
    }
}

class NotesPage {
    private readonly discovery: Discovery;
    private readonly home: NotesHome;
    private editor: HTMLElement;
    private readonly error: HTMLElement;
    private active?: { id: string; title: string; frame: DraftFrame; name: NoteTitle; folder: string; deleted?: HTMLElement; backlinks?: Backlinks };
    private switching = false;
    // The folder whose page the editor column shows, if any.
    private folder: string | undefined;
    private stopped = false;
    private restoreVersion = 0;
    private waitingForStored = false;
    private restoring?: { readonly id: string; readonly version: number };
    private readonly frameName = window.name;
    private readonly frame = notesFrame(this.frameName);
    private center = this.frame?.center === true;
    private sessionReady = false;
    private applyingSession = false;
    private waitingForSession = false;
    private readonly rememberOnLeave = () => {
        if (this.frame !== undefined && window.name === this.frameName && this.center && this.active !== undefined) {
            this.remember(this.active.id);
        }
        this.sessionChanged();
        void this.flushForNavigation().catch(() => {});
    };
    private readonly shortcut = (event: KeyboardEvent) => {
        if (!isNewNoteShortcut(event)) return;
        event.preventDefault();
        this.discovery.createNoteHere();
    };
    // The editor frame keeps the caret's keystrokes, so it relays New note to the page.
    private readonly frameShortcut = (event: MessageEvent) => {
        if (event.data?.channel !== NOTE_SHORTCUT_CHANNEL || event.data.shortcut !== "new-note") return;
        if (!Array.from(this.root.querySelectorAll("iframe")).some(frame => frame.contentWindow === event.source)) return;
        this.discovery.createNoteHere();
    };
    // The note editor frame reports its Full width choice; every open note follows it.
    // The note editor frame asks for a [[link]] target; the page opens it in the current tab or a new one.
    private readonly linkRequested = (event: MessageEvent) => {
        const data = event.data as Partial<NoteLinkOpen> | null | undefined;
        if (data?.channel !== NOTE_LINK_CHANNEL || data.kind !== "open" || !validNoteId(data.id) || typeof data.newTab !== "boolean") return;
        const frames = Array.from(this.root.querySelectorAll("iframe"));
        if (!frames.some(frame => frame.contentWindow === event.source)) return;
        void this.open(data.id, data.newTab, false, checkReveal(data.reveal?.block, data.reveal?.heading));
    };
    private readonly widthChanged = (event: MessageEvent) => {
        if (event.data?.channel !== NOTE_WIDTH_CHANNEL || typeof event.data.fullWidth !== "boolean") return;
        const frames = Array.from(this.root.querySelectorAll("iframe"));
        if (!frames.some(frame => frame.contentWindow === event.source)) return;
        this.root.classList.toggle("notes-full-width", event.data.fullWidth);
    };

    // The note editor frame reports a tag change; the Tags tab lists the new counts.
    private readonly tagsChanged = (event: MessageEvent) => {
        if (event.data?.channel !== NOTE_TAGS_CHANNEL) return;
        const frames = Array.from(this.root.querySelectorAll("iframe"));
        if (!frames.some(frame => frame.contentWindow === event.source)) return;
        this.discovery.tagsChanged();
    };

    private readonly placementChanged = (event: MessageEvent) => {
        if (event.source !== window.parent || event.data?.channel !== NOTES_PLACEMENT_CHANNEL
            || event.data.frame !== this.frameName || typeof event.data.center !== "boolean") return;
        const frame = this.frame;
        if (frame === undefined) return;
        this.center = event.data.center;
        if (!this.center) {
            this.waitingForStored = false;
            this.waitingForSession = false;
            if (clearOwnedNote(frame.id)) this.sendSelection({ channel: NOTES_SELECTION_CHANNEL, frame: this.frameName, kind: "release" });
            if (clearOwnedSession(this.frameName)) this.sendSession({ channel: NOTES_SESSION_CHANNEL, frame: this.frameName, kind: "release" });
            return;
        }
        const pending = this.restoring;
        this.remember(this.active?.id ?? (pending?.version === this.restoreVersion ? pending.id : undefined), true);
        this.sessionChanged();
    };
    private readonly shownAgain = (event: MessageEvent) => {
        if (event.source !== window.parent || event.data?.channel !== NOTES_SHOWN_CHANNEL || event.data.frame !== this.frameName) return;
        this.discovery.readSavedLayout();
    };
    private readonly storedSelection = (event: MessageEvent) => {
        if (event.source !== window.parent || event.data?.channel !== NOTES_SELECTION_CHANNEL || event.data.frame !== this.frameName
            || event.data.kind !== "restored" || (event.data.id !== null && !validNoteId(event.data.id))) return;
        if (!this.waitingForStored || !this.center || this.restoreVersion !== 0 || this.stopped) return;
        this.waitingForStored = false;
        const id = event.data.id ?? undefined;
        this.remember(id, true);
        if (id !== undefined) void this.restore(id);
    };
    private readonly storedSession = (event: MessageEvent) => {
        if (event.source !== window.parent || event.data?.channel !== NOTES_SESSION_CHANNEL || event.data.frame !== this.frameName
            || event.data.kind !== "restored") return;
        if (!this.waitingForSession || !this.center || this.restoreVersion !== 0 || this.stopped) return;
        this.waitingForSession = false;
        const state = validNotesSession(event.data.state);
        if (state) this.applySession(state);
    };
    private readonly tabs: NoteTabs;
    private focusToggle?: HTMLButtonElement;
    private stopFocusWatch?: () => void;

    constructor(
        private readonly root: HTMLElement,
        private readonly api: NotesApi,
        private readonly desktop: VeraPageDesktopContext,
    ) {
        const page = document.createElement("main");
        page.className = "notes-page";
        this.error = alert();
        const layout = document.createElement("div");
        layout.className = "notes-layout";
        this.editor = document.createElement("div");
        this.editor.className = "notes-editor";
        this.home = new NotesHome(this.api, {
            open: id => void this.open(id),
            openPin: pin => void this.discovery.openPin(pin),
            unpin: pin => void this.discovery.unpin(pin),
            create: () => void this.create(""),
            error: error => this.showError(error),
        });
        this.editor.append(this.home.element);
        this.tabs = new NoteTabs({
            activate: index => void this.activateTab(index),
            close: index => void this.closeTab(index),
            add: () => void this.addTab(),
            changed: () => this.sessionChanged(),
            dropped: title => this.discovery.announce(`Closed “${title}” to keep ${MAX_TABS} tabs open.`),
        });
        this.discovery = new Discovery(this.api, {
            open: (id, newTab) => this.open(id, newTab),
            showFolder: (folder, folderPage) => this.showFolder(folder, folderPage),
            create: folder => this.create(folder),
            rename: (id, title) => this.rename(id, title),
            remove: (kind, id) => this.remove(kind, id),
            error: error => this.showError(error),
            search: (query, options) => this.desktop.openSearch({ tab: "notes", query, options }),
            pinsChanged: () => {
                if (this.home.element.isConnected) void this.home.render();
            },
            home: () => void this.goHome(),
            changed: () => {
                if (this.home.element.isConnected) void this.home.render();
            },
            libraryChanged: () => {
                if (this.home.element.isConnected) void this.home.render();
                void this.syncActiveTitle();
            },
            sessionChanged: () => this.sessionChanged(),
            activeFolder: () => this.activeFolder(),
        }, layout, desktop);
        const column = document.createElement("div");
        column.className = "notes-editor-column";
        const strip = document.createElement("div");
        strip.className = "notes-strip";
        const focus = button("Focus", () => {
            const on = focus.getAttribute("aria-pressed") !== "true";
            if (!this.desktop.setFocusMode(on)) return;
            focus.setAttribute("aria-pressed", String(on));
            focus.textContent = on ? "Exit focus" : "Focus";
        }, "focus-toggle");
        focus.title = "Hide the sidebars to write without distraction";
        focus.setAttribute("aria-pressed", "false");
        this.focusToggle = focus;
        this.stopFocusWatch = this.desktop.subscribeFocusEnd(() => {
            focus.setAttribute("aria-pressed", "false");
            focus.textContent = "Focus";
        });
        strip.append(this.tabs.element, this.discovery.parts.toggle, focus);
        column.append(strip, this.editor);
        layout.append(this.discovery.element, this.discovery.widthGrip.element, column);
        page.append(this.error, layout);
        this.root.replaceChildren(page);
    }

    start(): void {
        window.addEventListener("pagehide", this.rememberOnLeave);
        window.addEventListener("message", this.placementChanged);
        window.addEventListener("message", this.shownAgain);
        window.addEventListener("message", this.storedSelection);
        window.addEventListener("message", this.storedSession);
        window.addEventListener("message", this.widthChanged);
        window.addEventListener("message", this.tagsChanged);
        window.addEventListener("message", this.linkRequested);
        void this.api.noteWidthFull().then(full => this.root.classList.toggle("notes-full-width", full)).catch(() => undefined);
        window.addEventListener("keydown", this.shortcut);
        window.addEventListener("message", this.frameShortcut);
        const storedSession = this.center || this.frame === undefined ? readStoredSession(this.frameName) : undefined;
        if (storedSession?.state) this.applySession(storedSession.state);
        if (this.center && this.frame !== undefined && storedSession === undefined) {
            this.waitingForSession = true;
            this.sendSession({ channel: NOTES_SESSION_CHANNEL, frame: this.frameName, kind: "restore" });
        }
        const saved = this.center ? readActiveNote() : undefined;
        if (this.center && this.frame !== undefined && saved === undefined) {
            this.waitingForStored = true;
            this.sendSelection({ channel: NOTES_SELECTION_CHANNEL, frame: this.frameName, kind: "restore" });
        } else {
            this.remember(saved?.id, true);
            if (saved?.id !== undefined) void this.restore(saved.id);
        }
        this.desktop.setOpenHandler((query, request) => this.show(query, request.history));
        this.desktop.setCloseTabHandler(() => this.closeActiveTab());
        this.visit(true);
        this.discovery.start();
        this.discovery.markHome(true);
        void this.home.render();
        this.sessionReady = true;
    }

    private sendSelection(message: NotesSelectionRequest | NotesSelectionValue): void {
        if (window.parent !== window) window.parent.postMessage(message, "file://");
    }

    private sendSession(message: NotesSessionRequest | NotesSessionValue): void {
        if (window.parent !== window) window.parent.postMessage(message, "file://");
    }

    private captureSession(): NotesSessionState {
        const tabs = this.tabs.tabs.map(tab => ({
            id: validNoteId(tab.id) ? tab.id : null,
            title: tab.title.slice(0, MAX_SESSION_TITLE_LENGTH),
        }));
        if (!tabs.length) tabs.push({ id: null, title: NEW_TAB_TITLE });
        const active = Math.max(0, Math.min(tabs.length - 1, this.tabs.active));
        const { folder, expanded, collapsed } = this.discovery.sessionState();
        return {
            tabs,
            active,
            folder: validNoteId(folder) ? folder : "",
            expanded: [...expanded].slice(0, 200),
            collapsed: [...collapsed].slice(0, 200),
        };
    }

    private sessionChanged(): void {
        if ((!this.center && this.frame !== undefined) || !this.sessionReady || this.applyingSession || this.stopped) return;
        const state = this.captureSession();
        if (!writeStoredSession(this.frameName, state)) return;
        if (this.center && this.frame !== undefined) {
            this.sendSession({ channel: NOTES_SESSION_CHANNEL, frame: this.frameName, kind: "state", state });
        }
    }

    private applySession(state: NotesSessionState): void {
        if (this.stopped) return;
        this.applyingSession = true;
        try {
            this.tabs.restore(state.tabs, state.active);
            this.discovery.restoreSession(state.folder, state.expanded, state.collapsed);
        } finally {
            this.applyingSession = false;
        }
    }

    private remember(id: string | undefined, claim = false): void {
        if (!this.center || this.frame === undefined || !writeActiveNote(this.frame.id, id, claim)) return;
        this.sendSelection({ channel: NOTES_SELECTION_CHANNEL, frame: this.frameName, kind: "selection", id: validNoteId(id) ? id : null });
    }

    private async restore(id: string): Promise<void> {
        const version = this.restoreVersion;
        const pending = { id, version };
        this.restoring = pending;
        const current = () => !this.stopped && this.restoreVersion === version;
        try {
            await this.showNote(id, current);
            if (current() && this.active?.id === id) {
                this.placeTab(id, false);
                this.visit(true);
                await this.discovery.revealNote(id);
            }
        } catch (error) {
            if (current()) {
                if (error instanceof NoteUnavailableError && this.center && readActiveNote()?.id === id) this.remember(undefined);
                this.showError(error);
            }
        } finally {
            if (this.restoring === pending) this.restoring = undefined;
        }
    }

    stop(): void {
        this.stopped = true;
        this.stopFocusWatch?.();
        if (this.focusToggle?.getAttribute("aria-pressed") === "true") this.desktop.setFocusMode(false);
        window.removeEventListener("pagehide", this.rememberOnLeave);
        window.removeEventListener("message", this.placementChanged);
        window.removeEventListener("message", this.shownAgain);
        window.removeEventListener("message", this.storedSelection);
        window.removeEventListener("message", this.storedSession);
        window.removeEventListener("message", this.tagsChanged);
        window.removeEventListener("message", this.linkRequested);
        window.removeEventListener("keydown", this.shortcut);
        window.removeEventListener("message", this.frameShortcut);
        this.desktop.setContextProvider(undefined);
        this.desktop.setOpenHandler(undefined);
        this.desktop.setCloseTabHandler(undefined);
        this.discovery.stop();
        this.home.stop();
        this.releaseActive();
    }

    private async open(id: string, newTab = false, reveal = false, link: NoteReveal | null = null): Promise<boolean> {
        if (this.switching) return false;
        if (id === this.active?.id) {
            if (link) this.revealInActive(link);
            return true;
        }
        this.restoreVersion++;
        this.setSwitching(true);
        try {
            if (!await this.flushForNavigation()) return false;
            await this.showNote(id, undefined, link);
            if (this.active?.id !== id) return false;
            this.placeTab(id, newTab);
            this.visit();
            if (reveal) await this.discovery.revealNote(id);
            return true;
        } catch (error) {
            if (!this.stopped) this.showError(error);
            return false;
        } finally {
            this.setSwitching(false);
        }
    }

    private revealInActive(reveal: NoteReveal): void {
        const message: NoteLinkReveal = { channel: NOTE_LINK_CHANNEL, kind: "reveal", reveal };
        this.active?.frame.contentWindow?.postMessage(message, window.location.origin);
    }

    // A note already in a tab moves to that tab; otherwise it fills the current tab or a new one.
    private placeTab(id: string, newTab: boolean): void {
        const tab = { id, title: this.active!.title };
        const existing = this.tabs.find(id);
        const current = this.tabs.tabs[this.tabs.active]!.id;
        if (existing >= 0) {
            const draft = current === "" ? this.tabs.active : -1;
            const target = draft >= 0 && draft < existing ? existing - 1 : existing;
            if (draft >= 0) this.tabs.remove(draft);
            this.tabs.set(target, tab);
            this.tabs.select(target);
        } else if (newTab && current !== null && current !== "") {
            this.tabs.select(this.tabs.insert(tab));
        } else {
            this.tabs.set(this.tabs.active, tab);
        }
        this.remember(id);
    }

    private async activateTab(index: number): Promise<void> {
        if (this.switching || index === this.tabs.active) return;
        const tab = this.tabs.tabs[index];
        if (tab === undefined) return;
        this.restoreVersion++;
        this.setSwitching(true);
        try {
            if (!await this.flushForNavigation()) return;
            const draft = this.active?.id === "" ? this.tabs.find("") : -1;
            const target = draft >= 0 && draft < index ? index - 1 : index;
            if (tab.id === null) this.showEmpty();
            else {
                await this.showNote(tab.id);
                if (this.active?.id !== tab.id) return;
            }
            if (draft >= 0) this.tabs.remove(draft);
            this.tabs.select(target);
            this.remember(tab.id ?? undefined);
            this.visit();
            if (tab.id !== null) await this.discovery.revealNote(tab.id);
        } catch (error) {
            if (!this.stopped) this.showError(error);
            // A tab whose note is gone cannot open, so it goes instead of lingering.
            if (error instanceof NoteUnavailableError) this.tabs.remove(index);
        } finally {
            this.setSwitching(false);
        }
    }

    // A lone empty tab has nothing to close, so Close Tab falls through to the desktop's own tab.
    private async closeActiveTab(): Promise<boolean> {
        const tabs = this.tabs.tabs;
        if (tabs.length === 1 && tabs[0]!.id === null) {
            if (!this.switching) {
                this.restoreVersion++;
                this.remember(undefined);
            }
            return false;
        }
        await this.closeTab(this.tabs.active);
        return true;
    }

    private async closeTab(index: number): Promise<void> {
        if (this.switching || this.tabs.tabs[index] === undefined) return;
        if (this.tabs.tabs.length === 1 && this.tabs.tabs[0]?.id === null) return;
        if (this.restoring !== undefined && this.tabs.tabs.length === 1 && this.active === undefined) return;
        if (index !== this.tabs.active) {
            this.tabs.remove(index);
            return;
        }
        this.restoreVersion++;
        this.setSwitching(true);
        try {
            if (!await this.flushForNavigation()) return;
            this.tabs.remove(index);
            const next = this.tabs.tabs[this.tabs.active]!;
            if (next.id === null) this.showEmpty();
            else await this.showNote(next.id);
            this.remember(next.id ?? undefined);
            this.visit();
        } catch (error) {
            if (!this.stopped) this.showError(error);
            this.tabs.set(this.tabs.active, { id: null, title: NEW_TAB_TITLE });
            this.showEmpty();
            this.remember(undefined);
            this.visit();
        } finally {
            this.setSwitching(false);
        }
    }

    private async addTab(): Promise<void> {
        if (this.switching) return;
        this.restoreVersion++;
        this.setSwitching(true);
        try {
            if (!await this.flushForNavigation()) return;
            const leavingDraft = this.active?.id === "";
            const inserted = this.tabs.insert({ id: null, title: NEW_TAB_TITLE });
            const draft = leavingDraft ? this.tabs.find("") : -1;
            const target = draft >= 0 && draft < inserted ? inserted - 1 : inserted;
            if (draft >= 0) this.tabs.remove(draft);
            this.tabs.select(target);
            this.showEmpty();
            this.remember(undefined);
            this.visit();
        } finally {
            this.setSwitching(false);
        }
    }

    private async goHome(): Promise<boolean> {
        if (this.switching) return false;
        this.restoreVersion++;
        this.setSwitching(true);
        try {
            if (!await this.flushForNavigation() || this.stopped) return false;
            this.tabs.set(this.tabs.active, { id: null, title: NEW_TAB_TITLE });
            this.showEmpty();
            this.remember(undefined);
            this.visit();
            return true;
        } finally {
            this.setSwitching(false);
        }
    }

    // Back and Forward return here in the current tab; a page link opens a note in a new one.
    private async show(query: VeraPageOpenQuery, history: boolean): Promise<boolean> {
        // The desktop's New note row runs the same action as the New note button on the Notes home.
        if (query.new !== undefined && !history) return this.create("");
        if (query.note !== undefined) return this.open(query.note, !history, true);
        if (!history) return false;
        if (query.folder !== undefined) return this.discovery.showFolder(query.folder);
        return Object.keys(query).length === 0 ? this.goHome() : false;
    }

    private visit(replace = false): void {
        this.desktop.recordVisit(this.place(), { replace });
    }

    private place(): VeraPageOpenQuery {
        if (this.active === undefined) return this.folder === undefined ? {} : { folder: this.folder };
        // A new note has no id until its first save.
        return this.active.id === "" ? { new: "1" } : { note: this.active.id };
    }

    private showEmpty(): void {
        this.releaseActive();
        const empty = document.createElement("div");
        empty.className = "notes-editor";
        empty.append(this.home.element);
        this.editor.replaceWith(empty);
        this.editor = empty;
        void this.home.render();
        this.discovery.showRoot();
        this.discovery.markSelected(undefined);
        this.discovery.markHome(true);
    }

    private releaseActive(): void {
        this.folder = undefined;
        const frame = this.active?.frame;
        this.active?.backlinks?.dispose();
        (frame?.contentWindow as TabEditorWindow | null)?.noteTab?.dispose();
        frame?.remove();
        this.active = undefined;
        this.desktop.setContextProvider(undefined);
        this.showError();
    }

    private async showFolder(folder: string, folderPage: HTMLElement): Promise<boolean> {
        if (this.switching) return false;
        this.restoreVersion++;
        this.setSwitching(true);
        try {
            if (!await this.flushForNavigation() || this.stopped) return false;
            this.releaseActive();
            const heading = folderPage.querySelector("h1, h2")?.textContent?.trim();
            this.tabs.set(this.tabs.active, { id: null, title: heading || NEW_TAB_TITLE });
            this.remember(undefined);
            this.editor.replaceWith(folderPage);
            this.editor = folderPage;
            this.folder = folder;
            this.discovery.markHome(false);
            this.visit();
            return true;
        } finally {
            this.setSwitching(false);
        }
    }

    private async rename(id: string, title: string): Promise<void> {
        await this.api.rename(id, title, true);
        if (this.active?.id === id) {
            this.active.title = title;
            this.active.name.set(title);
            void this.active.backlinks?.refresh().catch(error => this.showError(error));
        }
        this.tabs.rename(id, title);
    }

    // The open note saves first, so its latest text reaches the trash copy.
    private async remove(kind: "note" | "folder", id: string): Promise<boolean> {
        if (this.switching) return false;
        this.restoreVersion++;
        this.setSwitching(true);
        try {
            if (!await this.flushForNavigation()) return false;
            const gone = new Set((await this.api.trash(kind, id)).notes);
            const open = this.tabs.tabs[this.tabs.active]?.id;
            for (let index = this.tabs.tabs.length - 1; index >= 0; index--) {
                const note = this.tabs.tabs[index]!.id;
                if (note !== null && gone.has(note)) this.tabs.remove(index);
            }
            if (open != null && gone.has(open)) {
                const next = this.tabs.tabs[this.tabs.active]!;
                if (next.id === null) this.showEmpty();
                else await this.showNote(next.id);
                this.remember(next.id ?? undefined);
                this.visit();
            }
            return true;
        } finally {
            this.setSwitching(false);
        }
    }

    // The editor adopts a clean body itself and offers a review when it has edits, so only the title and tab label follow here.
    private async syncActiveTitle(): Promise<void> {
        const active = this.active;
        if (active === undefined || active.id === "") return;
        const head = await this.api.head(active.id).catch((error: unknown) => {
            if (error instanceof NotesApiError && error.status === 404 && this.active === active && active.deleted === undefined) this.markDeleted(active);
            return undefined;
        });
        if (head === undefined || this.active !== active || head.title === active.title) return;
        if (active.name.element.contains(document.activeElement)) return;
        active.title = head.title;
        active.name.set(head.title);
        this.tabs.rename(active.id, head.title);
    }

    // A draft remembers the folder it was made in; a saved note asks the store where it lives.
    private async activeFolder(): Promise<string> {
        const active = this.active;
        if (active === undefined) return "";
        if (active.id === "") return active.folder;
        const steps = await this.api.library<{ id: string }[]>("notePath", { id: active.id });
        return steps.at(-1)?.id ?? "";
    }

    private async create(folder: string): Promise<boolean> {
        if (this.switching) return false;
        this.restoreVersion++;
        this.setSwitching(true);
        try {
            if (!await this.flushForNavigation()) return false;
            if (this.stopped) return false;
            const title = "Untitled note";
            this.mountEditor("", title, folder);
            this.tabs.set(this.tabs.active, { id: "", title });
            this.remember(undefined);
            this.visit();
            this.active!.name.focus();
            return true;
        } catch (error) {
            if (!this.stopped) this.showError(error);
            return false;
        } finally {
            this.setSwitching(false);
        }
    }

    private async flushForNavigation(): Promise<boolean> {
        if (!this.active) return true;
        // A deleted note has nothing to save, and its notice already keeps the text on screen.
        if (this.active.deleted !== undefined) return true;
        const { frame, name } = this.active;
        const editor = (frame.contentWindow as TabEditorWindow | null)?.noteTab;
        // Both start now: a page being hidden gets no later turn.
        const saved = Promise.all([editor ? editor.flush() : true, name.save()]);
        if (frame.draftNote && !frame.draftNote.id) {
            try { await frame.draftNote.ensure(); }
            catch (error) {
                this.showError(error);
                await saved.catch(() => {});
                return false;
            }
        }
        const values = await saved;
        if (values.every(Boolean)) return true;
        // A failed save on a note another writer deleted keeps the page and shows the notice instead of a raw error.
        await this.checkDeleted();
        return false;
    }

    private async checkDeleted(): Promise<void> {
        const active = this.active;
        if (active === undefined || active.id === "" || active.deleted !== undefined) return;
        try {
            await this.api.head(active.id);
        } catch (error) {
            if (error instanceof NotesApiError && error.status === 404 && this.active === active) this.markDeleted(active);
        }
    }

    private markDeleted(active: NonNullable<NotesPage["active"]>): void {
        const banner = document.createElement("div");
        banner.className = "notes-deleted";
        banner.setAttribute("role", "alert");
        const message = document.createElement("span");
        message.textContent = "This note was deleted. The text below is kept so you can copy it.";
        banner.append(message);
        const text = (active.frame.contentWindow as TabEditorWindow | null)?.noteTab?.text() ?? "";
        if (text.trim() !== "") banner.append(button("Save as new note", () => void this.saveDeletedAsNew(active, text)));
        active.deleted = banner;
        active.name.element.after(banner);
        this.discovery.markSelected(undefined);
    }

    private async saveDeletedAsNew(active: NonNullable<NotesPage["active"]>, text: string): Promise<void> {
        if (this.switching || this.active !== active) return;
        this.restoreVersion++;
        this.setSwitching(true);
        try {
            const title = active.name.element.value.trim() || active.title;
            const note = await this.api.create(title, text);
            if (active.folder) await this.api.library("moveNote", { id: note.id, folder: active.folder }, true).catch(() => undefined);
            await this.showNote(note.id);
            if (this.active?.id !== note.id) return;
            this.placeTab(note.id, false);
            this.visit();
            this.discovery.refresh();
        } catch (error) {
            if (!this.stopped) this.showError(error);
        } finally {
            this.setSwitching(false);
        }
    }

    private async showNote(id: string, current: () => boolean = () => true, link: NoteReveal | null = null): Promise<void> {
        const note = await this.api.head(id).catch((error: unknown) => {
            if (error instanceof NotesApiError && error.status === 404) throw new NoteUnavailableError();
            throw error;
        });
        if (this.stopped || !current()) return;
        this.mountEditor(id, note.title, "", link);
    }

    private mountEditor(id: string, title: string, folder = "", link: NoteReveal | null = null): void {
        const frame: DraftFrame = document.createElement("iframe");
        frame.title = "Notes editor";
        frame.className = "notes-tab-editor";
        frame.src = this.api.editorUrl(id, link);
        const backlinks = id ? new Backlinks(this.api, id, (target, newTab, reveal) => void this.open(target, newTab, false, reveal), error => this.showError(error)) : undefined;
        const panel = document.createElement("div");
        panel.className = "notes-editor";
        const name = new NoteTitle(title, async value => {
            if (!id) await frame.draftNote!.ensure();
            if (!id || this.active?.title === value) return;
            await this.rename(id, value);
            this.discovery.refresh();
        }, error => this.showError(error), () => {
            frame.contentDocument?.querySelector<HTMLElement>(".cm-content")?.focus();
        });
        if (!id) {
            let pending: Promise<void> | undefined;
            let body = "";
            const persist = async (keep: boolean) => {
                const firstTitle = name.element.value.trim() || title;
                if (!keep && firstTitle === title && body === "") return;
                const firstText = body;
                const note = await this.api.create(firstTitle, firstText);
                id = note.id;
                frame.draftNote!.text = firstText;
                frame.draftNote!.id = id;
                if (folder) await this.api.library("moveNote", { id, folder }, true).catch(error => this.showError(error));
                if (this.stopped || this.active?.frame !== frame) return;
                this.active.id = id;
                this.active.title = firstTitle;
                name.set(firstTitle);
                this.placeTab(id, false);
                this.visit();
                if ((name.element.value.trim() || title) !== firstTitle) void name.save();
                this.discovery.markSelected(id);
                this.discovery.refresh();
            };
            const ensure = async (keep = false) => {
                // A write already in flight may have left a blank draft unsaved, so look again after it.
                if (pending) await pending;
                if (!id) await (pending ??= persist(keep).finally(() => { pending = undefined; }));
            };
            frame.draftNote = { text: "", ensure };
            const edited = () => { if (!id) void ensure().catch(error => this.showError(error)); };
            frame.addEventListener("notes-edit", event => {
                body = (event as CustomEvent<string>).detail;
                edited();
            });
        }
        this.releaseActive();
        panel.append(name.element, frame, ...(backlinks ? [backlinks.element] : []));
        this.editor.replaceWith(panel);
        this.editor = panel;
        this.active = { id, title, frame, name, folder, backlinks };
        if (backlinks) void backlinks.count().catch(error => this.showError(error));
        this.desktop.setContextProvider(() => {
            const text = (frame.contentWindow as TabEditorWindow | null)?.noteTab?.context();
            const label = this.active?.title ?? title;
            if (text === undefined || new TextEncoder().encode(label + text).length > CONTEXT_ITEM_SIZE_LIMIT) return undefined;
            return { label, text };
        });
        this.discovery.markSelected(id || undefined);
        this.discovery.markHome(false);
    }

    private setSwitching(disabled: boolean): void {
        this.switching = disabled;
        this.discovery.newNote.disabled = disabled;
        if (this.active) this.active.frame.inert = disabled;
    }

    private showError(error?: unknown): void {
        if (error instanceof NoteUnavailableError && this.active === undefined) {
            this.error.hidden = true;
            const empty = document.createElement("p");
            empty.className = "notes-empty notes-error";
            empty.setAttribute("role", "alert");
            empty.textContent = error.message;
            this.editor.replaceChildren(empty);
            return;
        }
        this.error.hidden = error === undefined;
        if (error !== undefined) {
            const message = error instanceof Error && error.message ? error.message : "Please try again.";
            this.error.textContent = message === "That file is empty." ? message : `Notes: ${message}`;
        }
    }
}

function alert(): HTMLElement {
    const element = document.createElement("p");
    element.className = "notes-error";
    element.setAttribute("role", "alert");
    element.hidden = true;
    return element;
}
