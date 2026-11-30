import { ChangeSet, Compartment, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { CONTEXT_ITEM_SIZE_LIMIT } from "../../../src/attachments/file-limits.ts";
import type { VeraAnnexContextItem, VeraAnnexDesktopContext } from "../../../src/sdk/annex-page-context.ts";
import { noteChanges } from "../changes.ts";
import type { ConflictChoice, NoteConflict, NoteConflictUpdate, NoteMark } from "../types.ts";
import { type NoteContent, NotesApi, NotesApiError } from "./api.ts";
import { ConflictBuffer, UNTRACKED_CONFLICT_MESSAGE, UntrackedConflictError, type LiveConflict } from "./conflict-buffer.ts";
import { createConflictBoxes, type ConflictBox } from "./conflict-boxes.ts";
import { conflictAnchor, draftText, placeConflict, type LoadedConflict } from "./conflict-placement.ts";
import { createDraftChips } from "./draft-chips.ts";
import { EditorBuffer } from "./editor-buffer.ts";
import { HistoryView } from "./history-view.ts";
import { PollLoop, type PollLoopOptions } from "./poll-loop.ts";
import { addRemoteMarks, remoteMarks } from "./remote-marks.ts";
import { applyPatch, SaveLoop, type SaveStatus } from "./save-loop.ts";

export interface NoteViewOptions {
    readonly pollTiming?: Pick<PollLoopOptions, "now" | "setTimer" | "clearTimer">;
    readonly initialConflicts?: readonly LoadedConflict[];
}

export class NoteView {
    readonly element: HTMLElement;
    private readonly title: HTMLInputElement;
    private readonly status: HTMLElement;
    private readonly contextNotice: HTMLElement;
    private readonly stopDraftChips: () => void;
    private readonly buffer: EditorBuffer;
    private readonly conflicts = new ConflictBuffer();
    private readonly conflictBoxes = createConflictBoxes((id, choice, text) => void this.chooseConflict(id, choice, text));
    private readonly editability = new Compartment();
    private readonly rows = new Map<number, LoadedConflict>();
    private readonly savedDrafts = new Map<number, string>();
    private readonly refusals = new Map<number, ConflictBox["refusal"]>();
    private renderQueued = false;
    private choosing = false;
    private readonly saver: SaveLoop;
    private readonly poller: PollLoop;
    private stopped = false;
    private paneVisible = typeof IntersectionObserver === "undefined";
    private liveError = false;
    private applyingRemote = false;
    private oversizedDraft = false;
    private savedTitle: string;
    private renaming: Promise<boolean> | undefined;
    private readonly editor: HTMLElement;
    private readonly noteTab: HTMLButtonElement;
    private readonly historyTab: HTMLButtonElement;
    private history: HistoryView | undefined;
    private transition: Promise<void> | undefined;
    private destroyed = false;

    constructor(
        private readonly api: NotesApi,
        readonly id: string,
        note: NoteContent,
        private readonly onRename: () => void,
        desktop: VeraAnnexDesktopContext,
        options: NoteViewOptions = {},
    ) {
        this.savedTitle = note.title;
        this.element = document.createElement("section");
        this.element.className = "notes-editor";
        this.element.setAttribute("aria-label", "Open note");
        const head = document.createElement("div");
        head.className = "notes-editor-head";
        this.title = document.createElement("input");
        this.title.className = "notes-title";
        this.title.setAttribute("aria-label", "Note title");
        this.title.value = note.title;
        this.title.addEventListener("change", () => void this.saveTitle());
        this.title.addEventListener("keydown", (event) => {
            if (event.key === "Enter") this.title.blur();
        });
        this.status = document.createElement("span");
        this.status.className = "notes-status";
        this.status.setAttribute("aria-live", "polite");
        this.status.textContent = "Saved";
        head.append(this.title, this.status);
        const chips = createDraftChips(desktop, () => this.currentTitle());
        this.stopDraftChips = chips.destroy;
        this.contextNotice = document.createElement("p");
        this.contextNotice.className = "notes-context-notice";
        this.contextNotice.setAttribute("role", "status");
        this.contextNotice.hidden = true;
        const tabs = document.createElement("div");
        tabs.className = "notes-tabs";
        this.noteTab = document.createElement("button");
        this.noteTab.type = "button";
        this.noteTab.textContent = "Note";
        this.noteTab.setAttribute("aria-current", "true");
        this.historyTab = document.createElement("button");
        this.historyTab.type = "button";
        this.historyTab.textContent = "History";
        this.noteTab.addEventListener("click", () => this.showNote());
        this.historyTab.addEventListener("click", () => void this.showHistory());
        tabs.append(this.noteTab, this.historyTab);
        this.editor = document.createElement("div");
        this.editor.className = "notes-editor-content";
        this.element.append(head, chips.element, this.contextNotice, tabs, this.editor);
        this.buffer = new EditorBuffer(
            this.editor,
            note.text,
            () => {
                this.saver.changed();
                this.renderConflicts();
            },
            (changes, oldText) => {
                this.mapUntracked(changes, oldText.length);
                if (this.applyingRemote) return;
                const wasPaused = this.conflicts.isPaused();
                this.conflicts.map(changes, oldText);
                if (!wasPaused && this.conflicts.isPaused()) {
                    this.saver.changed();
                    this.renderConflicts();
                }
            },
            [remoteMarks, this.conflictBoxes.extension, this.editability.of(editable(true))],
        );
        this.saver = new SaveLoop({
            rev: note.rev,
            text: note.text,
            buffer: this.buffer,
            save: (rev, text, updates) => this.api.save(this.id, rev, text, updates),
            prepareText: () => this.conflicts.project(this.buffer.getText()),
            prepareUpdates: () => this.pendingConflictUpdates(),
            onUpdatesSaved: (updates, rejected) => this.acknowledgeUpdates(updates, rejected),
            onUpdatesSettled: () => this.refreshConflictMetadata(),
            blockedReason: () => this.conflicts.isPaused() ? UNTRACKED_CONFLICT_MESSAGE : undefined,
            unsavedReason: () => this.oversizedDraft ? "Conflict draft exceeds 1 MiB. Shorten it to save." : undefined,
            applySaveResult: (sent, saved, patch, rows, rejected) => this.applySaveResult(sent, saved, patch, rows, rejected),
            onStatus: (status, message) => this.showStatus(status, message),
            onConflicts: () => {},
        });
        this.poller = new PollLoop({
            ...options.pollTiming,
            poll: () => this.poll(),
            isSaving: () => this.saver.isSaving() || this.conflicts.isPaused(),
            isVisible: () => this.isVisible(),
            subscribeVisibility: (listener) => {
                document.addEventListener("visibilitychange", listener);
                const page = document.documentElement;
                const observer = typeof IntersectionObserver === "undefined" ? undefined : new IntersectionObserver((entries) => {
                    const entry = entries.find((item) => item.target === page);
                    if (entry === undefined || this.paneVisible === entry.isIntersecting) return;
                    this.paneVisible = entry.isIntersecting;
                    listener();
                });
                observer?.observe(page);
                return () => {
                    observer?.disconnect();
                    document.removeEventListener("visibilitychange", listener);
                };
            },
            onError: (error) => {
                if (this.stopped) return;
                if (error instanceof UntrackedConflictError) {
                    this.pauseLiveUpdates();
                    return;
                }
                this.liveError = true;
                const message = error instanceof Error && error.message ? error.message : "Please try again.";
                this.status.textContent = `Live update failed: ${message}`;
                this.status.classList.add("notes-error");
            },
        });
        this.installLoadedConflicts(options.initialConflicts ?? [], note.text);
        this.renderConflicts();
        this.poller.start();
        this.element.addEventListener("keydown", (event) => {
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
                event.preventDefault();
                event.stopPropagation();
                void this.flush();
            }
        });
    }

    async flush(): Promise<boolean> {
        if (this.transition !== undefined) await this.transition;
        const saved = await this.saver.saveNow();
        const named = await this.saveTitle();
        return saved && named;
    }

    addEditorPicker(element: HTMLElement): void {
        this.element.querySelector(".notes-editor-head")?.append(element);
    }

    focusTitle(): void {
        this.title.focus();
        this.title.select();
    }

    contextItem(): VeraAnnexContextItem | undefined {
        const label = this.currentTitle();
        const selection = this.buffer.getSelection();
        const text = selection ?? this.buffer.getText();
        const encoder = new TextEncoder();
        if (label.length + text.length > CONTEXT_ITEM_SIZE_LIMIT
            || encoder.encode(label).length + encoder.encode(text).length > CONTEXT_ITEM_SIZE_LIMIT) {
            this.contextNotice.textContent = selection === undefined
                ? "Note is too large. Select text to add to context."
                : "Selection is too large. Select less text.";
            this.contextNotice.hidden = false;
            return undefined;
        }
        this.contextNotice.hidden = true;
        return { label, text };
    }

    destroy(): void {
        this.stopped = true;
        this.destroyed = true;
        this.poller.stop();
        this.saver.stop();
        this.stopDraftChips();
        this.history?.destroy();
        this.buffer.destroy();
    }

    private currentTitle(): string {
        return this.title.value.trim() || "Untitled note";
    }

    private async showHistory(): Promise<void> {
        if (this.history !== undefined || this.transition !== undefined) return;
        this.editor.hidden = true;
        const pending = (async () => {
            if (!await this.saver.saveNow() || !await this.saveTitle() || this.destroyed
                || this.conflicts.isPaused() || this.rows.size > 0) {
                if (!this.destroyed) this.editor.hidden = false;
                return;
            }
            this.noteTab.removeAttribute("aria-current");
            this.historyTab.setAttribute("aria-current", "true");
            this.history = new HistoryView(this.api, this.id, rev => this.restoreRevision(rev));
            this.element.append(this.history.element);
            this.history.open();
        })();
        this.transition = pending;
        try { await pending; } finally { if (this.transition === pending) this.transition = undefined; }
    }

    private showNote(): void {
        if (this.transition !== undefined) return;
        this.history?.destroy();
        this.history?.element.remove();
        this.history = undefined;
        this.editor.hidden = false;
        this.historyTab.removeAttribute("aria-current");
        this.noteTab.setAttribute("aria-current", "true");
    }

    private async restoreRevision(rev: number): Promise<void> {
        if (this.transition !== undefined) return;
        const pending = (async () => {
            await this.api.restore(this.id, rev);
            const note = await this.api.read(this.id);
            if (this.destroyed) return;
            this.buffer.applyReplacement(note.text);
            this.saver.reset(note.rev, note.text);
            this.onRename();
        })();
        this.transition = pending;
        try {
            await pending;
        } finally {
            if (this.transition === pending) this.transition = undefined;
        }
        if (!this.destroyed) this.showNote();
    }

    private saveTitle(): Promise<boolean> {
        if (this.renaming !== undefined) return this.renaming;
        const pending = this.renameUntilCurrent();
        this.renaming = pending;
        void pending.then(() => {
            if (this.renaming === pending) this.renaming = undefined;
        });
        return pending;
    }

    private async renameUntilCurrent(): Promise<boolean> {
        while (this.title.value.trim() !== this.savedTitle) {
            const title = this.title.value.trim() || "Untitled note";
            try {
                await this.api.rename(this.id, title);
                this.savedTitle = title;
                if (!this.title.value.trim()) this.title.value = title;
                this.onRename();
            } catch (error) {
                const message = error instanceof Error && error.message ? error.message : "Please try again.";
                this.status.textContent = `Could not rename: ${message}`;
                this.status.classList.add("notes-error");
                return false;
            }
        }
        return true;
    }

    private showStatus(status: SaveStatus, message?: string): void {
        this.status.classList.toggle("notes-error", status === "error");
        if (status === "waiting") this.status.textContent = "Unsaved";
        else if (status === "saving") this.status.textContent = "Saving";
        else if (status === "saved") this.status.textContent = "Saved";
        else if (this.conflicts.isPaused()) this.status.textContent = message ?? UNTRACKED_CONFLICT_MESSAGE;
        else this.status.textContent = `Save failed: ${message ?? "Please try again."} Press Cmd+S to retry.`;
    }

    private async poll(): Promise<void> {
        const base = this.saver.snapshot();
        const head = await this.api.head(this.id);
        if (!this.canApply(base.rev)) return;
        if (head.rev <= base.rev) {
            this.clearLiveError();
            return;
        }
        const changes = await this.api.changes(this.id, base.rev);
        if (!this.canApply(base.rev)) return;
        const text = "text" in changes ? changes.text : applyPatch(base.text, changes.patch);
        if (this.conflicts.project(this.buffer.getText()) !== base.text || this.pendingConflictUpdates().length > 0) {
            if (await this.saver.saveNow()) this.showMarks(text, changes.marks);
            return;
        }
        this.saver.receive(base.rev, changes.rev, text, () => {
            this.reconcile(base.text, text);
            this.showMarks(text, changes.marks);
        });
        this.clearLiveError();
    }

    private isVisible(): boolean {
        if (document.visibilityState !== "visible" || !this.paneVisible) return false;
        if (typeof IntersectionObserver === "undefined") return true;
        const bounds = document.documentElement.getBoundingClientRect();
        return bounds.width > 0 && bounds.height > 0;
    }

    private canApply(rev: number): boolean {
        return !this.stopped
            && this.transition === undefined
            && !this.choosing
            && this.history === undefined
            && this.isVisible()
            && !this.conflicts.isPaused()
            && !this.saver.isSaving()
            && this.saver.snapshot().rev === rev;
    }

    private reconcile(base: string, head: string): void {
        const mine = this.buffer.getText();
        let result: ReturnType<ConflictBuffer["prepare"]>;
        try {
            result = this.conflicts.prepare(base, mine, head);
        } catch (error) {
            if (error instanceof UntrackedConflictError) this.pauseLiveUpdates();
            throw error;
        }
        this.applyingRemote = true;
        try {
            this.buffer.applyRemote(noteChanges(mine, result.text));
        } finally {
            this.applyingRemote = false;
        }
        this.conflicts.replace(result.conflicts);
        this.renderConflicts();
    }

    private pauseLiveUpdates(): void {
        this.conflicts.pause();
        this.saver.changed();
        this.renderConflicts();
    }

    private showMarks(head: string, marks: readonly NoteMark[]): void {
        const text = this.buffer.getText();
        const map = ChangeSet.of(noteChanges(head, text), head.length);
        const visible = marks
            .filter((mark) => isKnownAuthor(mark.author) && mark.start >= 0 && mark.end >= mark.start && mark.end <= head.length)
            .map((mark) => ({
                ...mark,
                start: map.mapPos(mark.start, -1),
                end: map.mapPos(mark.end, 1),
            }));
        addRemoteMarks(this.buffer.view, visible);
    }

    private clearLiveError(): void {
        if (!this.liveError) return;
        this.liveError = false;
        const status = this.buffer.getText() === this.saver.snapshot().text ? "saved" : "waiting";
        this.showStatus(status);
    }

    private installLoadedConflicts(rows: readonly LoadedConflict[], text: string): void {
        const tracked: LiveConflict[] = [];
        for (const row of rows) {
            const conflict = row.conflict;
            this.rows.set(conflict.id, row);
            this.savedDrafts.set(conflict.id, conflict.mine);
            const place = row.placement;
            if (place === undefined || place.touched) continue;
            tracked.push({
                id: conflict.id, from: place.from, to: place.to,
                kept: text.slice(place.from, place.to), mine: conflict.mine,
                blockId: conflict.blockId ?? null, mineInDocument: false,
            });
        }
        tracked.sort((left, right) => left.from - right.from);
        this.conflicts.replace(tracked);
    }

    private mapUntracked(changes: readonly import("../types.ts").NoteTextChange[], length: number): void {
        const mapped = ChangeSet.of(changes, length);
        for (const [id, row] of this.rows) {
            const place = row.placement;
            if (place === undefined) continue;
            this.rows.set(id, { ...row, placement: {
                ...place,
                from: mapped.mapPos(place.from, -1),
                to: mapped.mapPos(place.to, 1),
            } });
        }
    }

    private pendingConflictUpdates(): readonly NoteConflictUpdate[] {
        const updates: NoteConflictUpdate[] = [];
        const encoder = new TextEncoder();
        let count = 0;
        let bytes = 0;
        this.oversizedDraft = false;
        for (const conflict of this.conflicts.list(this.buffer.getText())) {
            const mine = conflict.mineInDocument === false ? conflict.mine : draftText(conflict.mine);
            const foldIds = conflict.foldIds ?? [];
            const changed = mine !== this.savedDrafts.get(conflict.id);
            if (!changed && foldIds.length === 0) continue;
            const available = 50 - count;
            if (available === 0 || (available === 1 && foldIds.length > 0)) break;
            const batch = foldIds.slice(0, available - 1);
            const deferMine = batch.length < foldIds.length;
            const size = deferMine ? 0 : encoder.encode(mine).byteLength;
            if (size > 1024 * 1024) {
                this.oversizedDraft = true;
                continue;
            }
            if (bytes + size > 1024 * 1024 && updates.length > 0) break;
            updates.push({ id: conflict.id, mine: deferMine ? "" : mine, foldIds: batch, deferMine: deferMine || undefined });
            count += batch.length + 1;
            bytes += size;
        }
        return updates;
    }

    private acknowledgeUpdates(updates: readonly NoteConflictUpdate[], rejected: readonly number[]): void {
        const rejectedIds = new Set(rejected);
        for (const update of updates) {
            if (rejectedIds.has(update.id)) {
                const text = this.buffer.getText();
                const conflict = this.conflicts.list(text).find(item => item.id === update.id);
                const changes = this.conflicts.resolve(update.id, "theirs", text);
                this.buffer.applyRemote(changes);
                for (const id of [update.id, ...(conflict?.foldIds ?? [])]) {
                    this.rows.delete(id);
                    this.savedDrafts.delete(id);
                    this.refusals.delete(id);
                }
                continue;
            }
            if (!update.deferMine) this.savedDrafts.set(update.id, update.mine);
            this.conflicts.acknowledge(update.id, update.foldIds ?? []);
            for (const id of update.foldIds ?? []) {
                this.rows.delete(id);
                this.savedDrafts.delete(id);
                this.refusals.delete(id);
            }
        }
    }

    private async refreshConflictMetadata(): Promise<void> {
        try {
            const page = await this.api.conflicts(this.id);
            if (this.stopped) return;
            const revisions = new Map<number, string | undefined>([[this.saver.snapshot().rev, this.saver.snapshot().text]]);
            const missing: Array<{ conflict: NoteConflict; original: string | undefined }> = [];
            for (const conflict of page.conflicts) {
                const previous = this.rows.get(conflict.id);
                if (previous !== undefined) {
                    this.rows.set(conflict.id, { conflict, placement: previous.placement });
                    continue;
                }
                if (!revisions.has(conflict.rev)) {
                    try {
                        revisions.set(conflict.rev, (await this.api.revision(this.id, conflict.rev)).text);
                    } catch {
                        revisions.set(conflict.rev, undefined);
                    }
                    if (this.stopped) return;
                }
                missing.push({ conflict, original: revisions.get(conflict.rev) });
            }
            const text = this.buffer.getText();
            const tracked = [...this.conflicts.list(text)];
            for (const { conflict, original } of missing) {
                const placement = original === undefined ? undefined : placeConflict(conflict, original, text);
                const row = original === undefined ? { ...conflict, at: null } : conflict;
                this.rows.set(conflict.id, { conflict: row, placement });
                this.savedDrafts.set(conflict.id, conflict.mine);
                if (placement === undefined || placement.touched) continue;
                if (tracked.some(item => item.from < placement.to && item.to > placement.from)) continue;
                tracked.push({
                    id: conflict.id, from: placement.from, to: placement.to,
                    kept: text.slice(placement.from, placement.to), mine: conflict.mine,
                    blockId: conflict.blockId ?? null, mineInDocument: false,
                });
            }
            tracked.sort((left, right) => left.from - right.from);
            this.conflicts.replace(tracked);
            this.renderConflicts();
        } catch (error) {
            if (!this.stopped) {
                const message = error instanceof Error && error.message ? error.message : "Please try again.";
                this.showStatus("error", message);
            }
        }
    }

    private applySaveResult(sent: string, saved: string, patch: readonly import("../types.ts").NoteTextChange[] | null, rows: readonly NoteConflict[], rejected: readonly number[]): void {
        const before = this.conflicts.list(this.buffer.getText());
        if (rows.length === 0 && before.length === 0 && rejected.length === 0) {
            if (patch !== null) this.buffer.applyPatch(patch);
            return;
        }
        const current = this.buffer.getText();
        const base = rows.length === 0 ? sent : this.saver.snapshot().text;
        const result = this.conflicts.prepare(base, current, saved);
        const existing = new Set(before.map(item => item.id));
        const temporary = new ConflictBuffer();
        temporary.replace(result.conflicts);
        const projected = temporary.project(result.text);
        let shift = 0;
        const used = new Set<number>();
        const mapped = result.conflicts.map((item) => {
            const start = item.from + shift;
            shift += item.kept.length - (item.to - item.from);
            if (existing.has(item.id)) return item;
            const row = rows.find(candidate => {
                const place = placeConflict(candidate, saved, projected);
                return !used.has(candidate.id) && place !== undefined && !place.touched && place.from === start;
            });
            if (row === undefined) throw new UntrackedConflictError();
            used.add(row.id);
            return { ...item, id: row.id, mineInDocument: true };
        });
        if (used.size !== rows.length) throw new UntrackedConflictError();
        this.applyingRemote = true;
        try { this.buffer.applyRemote(noteChanges(current, result.text)); }
        finally { this.applyingRemote = false; }
        this.conflicts.replace(mapped);
        for (const conflict of rows) {
            this.rows.set(conflict.id, { conflict, placement: undefined });
            this.savedDrafts.set(conflict.id, conflict.mine);
        }
        this.renderConflicts();
    }

    private async chooseConflict(id: number, choice: ConflictChoice, text?: string): Promise<void> {
        if (this.choosing || this.stopped) return;
        this.choosing = true;
        this.buffer.view.dispatch({ effects: this.editability.reconfigure(editable(false)) });
        this.renderConflicts();
        try {
            const saved = await this.saver.saveNow();
            const unfolded = this.conflicts.list(this.buffer.getText())
                .some(conflict => conflict.id === id && (conflict.foldIds?.length ?? 0) > 0);
            if (!saved && (unfolded || (choice !== "theirs"
                && (this.pendingConflictUpdates().length > 0 || this.oversizedDraft)))) return;
            await this.api.resolve(id, choice, text);
            if (this.stopped) return;
            const changes = this.conflicts.resolve(id, "theirs", this.buffer.getText());
            this.buffer.applyRemote(changes);
            this.rows.delete(id);
            this.savedDrafts.delete(id);
            this.refusals.delete(id);
            const current = await this.api.read(this.id);
            if (this.stopped) return;
            this.reconcile(this.saver.snapshot().text, current.text);
            this.saver.reset(current.rev, current.text);
            if (this.conflicts.project(this.buffer.getText()) !== current.text || this.pendingConflictUpdates().length > 0) this.saver.changed();
        } catch (error) {
            if (error instanceof NotesApiError && (error.code === "paragraph_changed" || error.code === "conflict_unanchored")) {
                this.refusals.set(id, { code: error.code, currentText: error.currentText });
            } else {
                const message = error instanceof Error && error.message ? error.message : "Please try again.";
                this.showStatus("error", message);
            }
        } finally {
            this.choosing = false;
            if (!this.stopped) {
                this.buffer.view.dispatch({ effects: this.editability.reconfigure(editable(true)) });
                this.renderConflicts();
            }
        }
    }

    private renderConflicts(): void {
        if (this.renderQueued || this.stopped) return;
        this.renderQueued = true;
        queueMicrotask(() => {
            this.renderQueued = false;
            if (this.stopped) return;
            const text = this.buffer.getText();
            const tracked = this.conflicts.list(text);
            const hidden = new Set(tracked.flatMap(item => item.foldIds ?? []));
            const boxes: ConflictBox[] = [];
            for (const [id, row] of this.rows) {
                if (hidden.has(id)) continue;
                const live = tracked.find(item => item.id === id);
                const place = live ?? row.placement;
                const from = place?.from ?? 0;
                const to = place?.to ?? from;
                const mine = live === undefined ? row.conflict.mine
                    : live.mineInDocument === false ? live.mine : draftText(live.mine);
                boxes.push({
                    conflict: { ...row.conflict, mine },
                    anchor: conflictAnchor(text, from, to),
                    busy: this.choosing,
                    refusal: this.refusals.get(id),
                });
            }
            this.conflictBoxes.update(this.buffer.view, boxes);
        });
    }
}

function isKnownAuthor(author: string): boolean {
    return author === "person" || author === "user" || author.startsWith("agent:") || author.startsWith("editor:");
}

function editable(value: boolean) {
    return [EditorView.editable.of(value), EditorState.readOnly.of(!value)];
}
