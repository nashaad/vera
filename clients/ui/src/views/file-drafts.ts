import type { FileEditRead, FileEditSave } from "../protocol/bridge.ts";
import { MAX_FILE_EDIT_BYTES, MAX_FILE_EDIT_DRAFT_BYTES } from "../protocol/bridge.ts";
import {
    activateFileTab,
    beginFileEdit,
    closeFileTab,
    completeFileSave,
    discardFileDraft,
    emptyFileTabs,
    fileTabDirty,
    openFileTab,
    setFileTabMode,
    type FileTab,
    type FileTabMode,
    type FileTabsState,
    type OpenFileTabOptions,
} from "./file-tabs.ts";

// Drafts outlive the Files view: switching sessions or panes must not drop unsaved text.
export interface DraftSession {
    readonly key: string;
    readonly agentId: string | undefined;
    readonly folder: string;
    state: FileTabsState;
    readonly texts: Map<string, DraftText>;
    holds: number;
}

interface DraftText {
    text: string;
    base: string;
    bytes: number;
    baseBytes: number;
}

export interface DirtyDraft {
    readonly key: string;
    readonly path: string;
    readonly label: string;
}

export interface FileDraftCloseHandle {
    paths(): readonly string[];
    saveAll(): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }>;
    discardAll(): void;
}

const sessions = new Map<string, DraftSession>();
const listeners = new Set<() => void>();
const encoder = new TextEncoder();

function emit(): void {
    for (const listener of [...listeners]) listener();
}

export function subscribeFileDrafts(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export function fileDraftSession(key: string, agentId: string | undefined, folder: string): DraftSession {
    let session = sessions.get(key);
    if (session === undefined) {
        // Clean state from closed views does not accumulate; dirty state is never pruned.
        for (const [candidateKey, candidate] of sessions) {
            if (candidateKey !== key && candidate.holds === 0 && !candidate.state.tabs.some((tab) => tab.draft?.dirty === true)) {
                sessions.delete(candidateKey);
            }
        }
        session = { key, agentId, folder, state: emptyFileTabs(), texts: new Map(), holds: 0 };
        sessions.set(key, session);
    }
    return session;
}

export function holdDraftSession(session: DraftSession): () => void {
    session.holds += 1;
    return () => {
        session.holds = Math.max(0, session.holds - 1);
        if (session.holds === 0 && !session.state.tabs.some((tab) => tab.draft?.dirty === true)) {
            sessions.delete(session.key);
            emit();
        }
    };
}

export function fileTabsSnapshot(session: DraftSession): FileTabsState {
    return session.state;
}

// The tab object is replaced when the tab closes, reopens or begins editing.
export function draftTabCurrent(session: DraftSession, path: string, tab: FileTab): boolean {
    const current = session.state.tabs.find((candidate) => candidate.path === path);
    return current === tab && !current.editing;
}

function update(session: DraftSession, state: FileTabsState): void {
    session.state = state;
    const open = new Set(state.tabs.map((tab) => tab.path));
    for (const path of session.texts.keys()) {
        if (!open.has(path)) session.texts.delete(path);
    }
    emit();
}

export function openDraftTab(session: DraftSession, path: string, options: OpenFileTabOptions = {}): void {
    update(session, openFileTab(session.state, path, options));
}

export function activateDraftTab(session: DraftSession, path: string): void {
    update(session, activateFileTab(session.state, path));
}

export function setDraftTabMode(session: DraftSession, path: string, mode: FileTabMode): void {
    update(session, setFileTabMode(session.state, path, mode));
}

export function closeDraftTab(session: DraftSession, path: string): void {
    session.texts.delete(path);
    update(session, closeFileTab(session.state, path));
}

export function closeAllDraftTabs(session: DraftSession): void {
    session.texts.clear();
    update(session, { ...session.state, tabs: [], activePath: null, notice: undefined });
}

function retainedDraftBytes(exceptKey: string, exceptPath: string): number {
    let total = 0;
    for (const session of sessions.values()) {
        for (const tab of session.state.tabs) {
            if (tab.draft === undefined) continue;
            if (session.key === exceptKey && tab.path === exceptPath) continue;
            const entry = session.texts.get(tab.path);
            if (entry !== undefined) total += entry.bytes + entry.baseBytes;
        }
    }
    return total;
}

function overBudget(session: DraftSession, path: string, bytes: number, baseBytes: number): boolean {
    return bytes > MAX_FILE_EDIT_BYTES
        || bytes + baseBytes + retainedDraftBytes(session.key, path) > MAX_FILE_EDIT_DRAFT_BYTES;
}

export function draftText(session: DraftSession, path: string): string | undefined {
    return session.texts.get(path)?.text;
}

export function draftBytes(session: DraftSession, path: string): number | undefined {
    return session.texts.get(path)?.bytes;
}

// Returns false when another session's retained drafts already fill the 8 MiB budget.
export function startDraft(session: DraftSession, path: string, read: Extract<FileEditRead, { readonly ok: true }>): boolean {
    if (session.agentId === undefined) return false;
    const bytes = encoder.encode(read.text).byteLength;
    if (bytes + bytes + retainedDraftBytes(session.key, path) > MAX_FILE_EDIT_DRAFT_BYTES) return false;
    let state = session.state;
    if (!state.tabs.some((tab) => tab.path === path)) state = openFileTab(state, path, { keep: true });
    if (!state.tabs.some((tab) => tab.path === path)) {
        update(session, state);
        return false;
    }
    session.texts.set(path, { text: read.text, base: read.text, bytes, baseBytes: bytes });
    update(session, beginFileEdit(state, path, {
        revision: read.revision,
        size: read.size,
        lines: read.lines,
        dirty: false,
        overBudget: bytes > MAX_FILE_EDIT_BYTES,
        sourceVersion: 1,
    }));
    return true;
}

// A clean tab follows the disk; a tab that became dirty during the read keeps its draft.
export function advanceCleanDraft(session: DraftSession, path: string, read: Extract<FileEditRead, { readonly ok: true }>): boolean {
    const tab = session.state.tabs.find((candidate) => candidate.path === path);
    const entry = session.texts.get(path);
    if (tab?.draft === undefined || entry === undefined || tab.draft.dirty || entry.text !== entry.base) return false;
    if (tab.draft.revision === read.revision && tab.draft.size === read.size && tab.draft.lines === read.lines && entry.text === read.text) return false;
    const textChanged = read.text !== entry.text;
    entry.text = read.text;
    entry.base = read.text;
    entry.bytes = encoder.encode(read.text).byteLength;
    entry.baseBytes = entry.bytes;
    const over = overBudget(session, path, entry.bytes, entry.baseBytes);
    update(session, {
        ...session.state,
        tabs: session.state.tabs.map((candidate) => candidate.path === path && candidate.draft !== undefined
            ? { ...candidate, draft: {
                ...candidate.draft,
                revision: read.revision,
                size: read.size,
                lines: read.lines,
                dirty: false,
                overBudget: over,
                sourceVersion: candidate.draft.sourceVersion + (textChanged ? 1 : 0),
            } }
            : candidate),
    });
    return true;
}

export function changeDraftText(session: DraftSession, path: string, text: string): void {
    const entry = session.texts.get(path);
    if (entry === undefined) return;
    entry.text = text;
    entry.bytes = encoder.encode(text).byteLength;
    const dirty = text !== entry.base;
    const over = overBudget(session, path, entry.bytes, entry.baseBytes);
    const tab = session.state.tabs.find((candidate) => candidate.path === path);
    if (tab?.draft === undefined) return;
    if (tab.draft.dirty === dirty && tab.draft.overBudget === over) return;
    update(session, { ...session.state, tabs: session.state.tabs.map((candidate) => candidate.path === path && candidate.draft !== undefined
        ? { ...candidate, draft: { ...candidate.draft, dirty, overBudget: over } }
        : candidate) });
}

export async function saveDraft(session: DraftSession, path: string): Promise<FileEditSave> {
    if (session.agentId === undefined) return { ok: false, kind: "error", reason: "Open a session to save this file." };
    const tab = session.state.tabs.find((entry) => entry.path === path);
    const entry = session.texts.get(path);
    const bridge = window.veraDesktop;
    if (tab?.draft === undefined || entry === undefined) {
        return { ok: false, kind: "error", reason: "This draft is no longer open." };
    }
    if (bridge === undefined) return { ok: false, kind: "error", reason: "This file could not be saved." };
    const sent = entry.text;
    const sentBytes = entry.bytes;
    if (tab.draft.overBudget) return { ok: false, kind: "error", reason: "This draft is over the edit budget. Reduce it before saving." };
    const result = await bridge.saveFileEdit(session.agentId, path, tab.draft.revision, sent).catch(() => ({
        ok: false as const,
        kind: "error" as const,
        reason: "This file could not be saved.",
    }));
    if (result.ok && session.texts.get(path) === entry) {
        // The saved bytes become the baseline; text typed during the request stays dirty.
        entry.base = sent;
        entry.baseBytes = sentBytes;
        update(session, completeFileSave(session.state, path, result.revision, result.size, result.lines, entry.text !== sent, overBudget(session, path, entry.bytes, entry.baseBytes)));
    }
    return result;
}

export function discardDraft(session: DraftSession, path: string): void {
    session.texts.delete(path);
    update(session, discardFileDraft(session.state, path));
}

export function dirtyDrafts(): readonly DirtyDraft[] {
    const found: DirtyDraft[] = [];
    for (const session of sessions.values()) {
        for (const tab of session.state.tabs) {
            if (!fileTabDirty(tab)) continue;
            found.push({ key: session.key, path: tab.path, label: tab.path });
        }
    }
    return found;
}

export async function saveAllDrafts(): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }> {
    for (const session of sessions.values()) {
        for (const tab of session.state.tabs) {
            if (!fileTabDirty(tab)) continue;
            if (session.holds === 0) {
                return { ok: false, reason: `Reopen the session for ${session.folder} to save this file.` };
            }
            const result = await saveDraft(session, tab.path);
            if (!result.ok) return { ok: false, reason: result.reason };
        }
    }
    return { ok: true };
}

// Drops every unsaved draft, used only after an explicit Discard.
export function discardAllDrafts(): void {
    for (const session of sessions.values()) {
        session.texts.clear();
        update(session, session.state.tabs.reduce((state, tab) => discardFileDraft(state, tab.path), session.state));
    }
}

export function dirtyDraftPaths(): readonly string[] {
    return dirtyDrafts().map((draft) => draft.path);
}
