import type { NoteConflict, NoteConflictUpdate, NoteSaveEditor, NoteTextChange, SaveNoteResult } from "../types.ts";
import { singleTextChange, textFingerprint } from "../save-change.ts";
import { NotesOfflineError, OFFLINE_MESSAGE, type LeavingSave } from "./api.ts";
import { observeReconnectVisibility, subscribeReconnect } from "./reconnect-events.ts";

export type SaveStatus = "saved" | "waiting" | "saving" | "error";

export interface SaveBuffer {
    getText(): string;
    beginSave(): void;
    applyPatch(patch: readonly NoteTextChange[]): void;
    endSave(): void;
}

export interface SaveLoopOptions<TContext = undefined> {
    readonly rev: number;
    readonly text: string;
    readonly buffer: SaveBuffer;
    readonly save: (baseRev: number, text: string, updates: readonly NoteConflictUpdate[], editor: NoteSaveEditor, signal: AbortSignal) => Promise<SaveNoteResult>;
    readonly saveLeaving?: (baseRev: number, leaving: LeavingSave, updates: readonly NoteConflictUpdate[], editor: NoteSaveEditor, signal: AbortSignal) => Promise<SaveNoteResult>;
    readonly onStatus: (status: SaveStatus, message?: string) => void;
    readonly onConflicts: (conflicts: readonly NoteConflict[]) => void;
    readonly prepareText?: () => string;
    readonly prepareUpdates?: () => readonly NoteConflictUpdate[];
    readonly onUpdatesSaved?: (updates: readonly NoteConflictUpdate[], rejected: readonly number[]) => boolean | void | Promise<boolean | void>;
    readonly onUpdatesSettled?: (rejected: readonly number[]) => void | Promise<void>;
    readonly blockedReason?: () => string | undefined;
    readonly unsavedReason?: () => string | undefined;
    readonly captureSave?: (sent: string) => TContext;
    readonly applySaveResult?: (sent: string, saved: string, patch: readonly NoteTextChange[] | null, conflicts: readonly NoteConflict[], rejected: readonly number[], mergeBase?: string, mergeHead?: string, context?: TContext) => void;
    readonly recoverSaveResult?: (error: unknown, sent: string, conflicts: readonly NoteConflict[]) => Promise<boolean>;
    readonly onSaved?: (baseRev: number, rev: number) => void;
    readonly setTimer?: (callback: () => void, milliseconds: number) => ReturnType<typeof setTimeout>;
    readonly clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
}

const SAVE_DELAY_MS = 800;
const SAVE_MAX_DELAY_MS = 5_000;
const SAVE_TIMEOUT_MS = 10_000;

class SaveTimeoutError extends Error {}

interface ActiveSave<TContext> {
    readonly sequence: number;
    readonly baseRev: number;
    readonly baseText: string;
    readonly text: string;
    readonly updates: readonly NoteConflictUpdate[];
    readonly leaving: boolean;
    readonly context: TContext | undefined;
}

interface RetryPredecessor<TContext> {
    readonly operation: ActiveSave<TContext>;
    readonly head: string;
}

export class SaveLoop<TContext = undefined> {
    private rev: number;
    private savedText: string;
    private timer: ReturnType<typeof setTimeout> | undefined;
    private deadline: ReturnType<typeof setTimeout> | undefined;
    private running: Promise<boolean> | undefined;
    private drainRequested = false;
    private readonly setTimer: NonNullable<SaveLoopOptions<TContext>["setTimer"]>;
    private readonly clearTimer: NonNullable<SaveLoopOptions<TContext>["clearTimer"]>;
    private stopped = false;
    private suspended = false;
    private deferredUpdatesSettled: readonly number[] | undefined;
    private readonly editorId = globalThis.crypto.randomUUID();
    private sequence = 0;
    private active: ActiveSave<TContext> | undefined;
    private unanswered: ActiveSave<TContext> | undefined;
    private retryPredecessor: RetryPredecessor<TContext> | undefined;
    private retryTimer: ReturnType<typeof setTimeout> | undefined;
    private retryDelay = 1_000;
    private offline = false;
    private retryOnSettlement = false;
    private replaySuperseded = false;

    private readonly visibility = observeReconnectVisibility(() => this.reconnect());
    private readonly unsubscribeReconnect = subscribeReconnect(() => this.reconnect(), true);

    private reconnect(): void {
        if (this.stopped || !this.visibility.visible()) return;
        const running = this.running;
        if (running !== undefined) {
            if (!this.retryOnSettlement) {
                this.retryOnSettlement = true;
                const settled = () => {
                    this.retryOnSettlement = false;
                    if (this.offline && this.visibility.visible()) queueMicrotask(() => this.reconnect());
                };
                void running.then(settled, settled);
            }
            return;
        }
        if (this.offline) void this.save(false);
    }

    constructor(private readonly options: SaveLoopOptions<TContext>) {
        this.rev = options.rev;
        this.savedText = options.text;
        this.setTimer = options.setTimer ?? ((callback, milliseconds) => globalThis.setTimeout(callback, milliseconds));
        this.clearTimer = options.clearTimer ?? (timer => globalThis.clearTimeout(timer));
    }

    reset(rev: number, text: string): void {
        this.rev = rev;
        this.savedText = text;
        this.options.onStatus("saved");
    }

    changed(): void {
        if (this.stopped || this.suspended) return;
        if (this.offline) return;
        if (this.timer !== undefined) this.clearTimer(this.timer);
        this.timer = undefined;
        if (this.showBlocked()) return;
        this.options.onStatus("waiting");
        this.timer = this.setTimer(() => {
            this.timer = undefined;
            if (this.running === undefined) void this.save(false);
        }, SAVE_DELAY_MS);
        if (this.deadline === undefined) {
            this.deadline = this.setTimer(() => {
                this.deadline = undefined;
                if (this.timer !== undefined) this.clearTimer(this.timer);
                this.timer = undefined;
                if (!this.stopped) void this.save(false);
            }, SAVE_MAX_DELAY_MS);
        }
    }

    saveNow(): Promise<boolean> {
        return this.save(true);
    }

    saveForPoll(): Promise<boolean> {
        return this.offline ? Promise.resolve(false) : this.save(false);
    }

    leave(): void {
        if (this.stopped || this.suspended) return;
        this.suspended = true;
        this.clearRetry();
        this.drainRequested = false;
        if (this.timer !== undefined) this.clearTimer(this.timer);
        this.timer = undefined;
        this.clearDeadline();
        if (this.options.saveLeaving === undefined || this.showBlocked()) return;
        let text: string;
        let updates: readonly NoteConflictUpdate[];
        try {
            text = this.preparedText();
            updates = snapshotUpdates(this.options.prepareUpdates?.() ?? []);
        } catch (error) {
            const message = error instanceof Error && error.message ? error.message : "Please try saving again.";
            this.options.onStatus("error", message);
            return;
        }
        const previous = this.active ?? this.unanswered;
        if (previous === undefined && text === this.savedText && updates.length === 0) return;
        if (this.active !== undefined && this.active.text === text && sameUpdates(this.active.updates, updates)) return;
        const sequence = ++this.sequence;
        const operation: ActiveSave<TContext> = {
            sequence, baseRev: this.rev, baseText: this.savedText, text, updates, leaving: true,
            context: this.options.captureSave?.(text),
        };
        const leaving = this.leavingRequest(operation, previous);
        if (this.running !== undefined && previous === undefined) {
            void this.timedSave(signal => this.options.saveLeaving!(operation.baseRev, leaving, updates, { id: this.editorId, seq: sequence }, signal)).catch(error => {
                if (!this.stopped) this.options.onStatus("error", error instanceof Error ? error.message : "Please try saving again.");
            });
            return;
        }
        if (this.active !== undefined) this.options.buffer.endSave();
        this.options.buffer.beginSave();
        this.active = operation;
        this.options.onStatus("saving");
        const running = this.saveLeaving(operation, leaving, this.retryPredecessor);
        this.running = running;
        void running.then(saved => {
            if (this.running !== running) return;
            this.running = undefined;
            if (this.stopped || !saved || this.showBlocked()) return;
            const dirty = this.preparedText() !== this.savedText || (this.options.prepareUpdates?.().length ?? 0) > 0;
            if (dirty) this.changed();
            else if (!this.showUnsaved()) this.options.onStatus("saved");
        });
    }

    resume(): void {
        if (this.stopped) return;
        this.suspended = false;
        const rejected = this.deferredUpdatesSettled;
        this.deferredUpdatesSettled = undefined;
        if (rejected !== undefined) void this.settleUpdates(rejected);
        if (this.unanswered !== undefined) {
            if (this.offline) this.scheduleRetry();
            else this.changed();
        }
    }

    private save(drain: boolean): Promise<boolean> {
        if (this.stopped || this.suspended) return Promise.resolve(false);
        this.clearRetry();
        if (this.timer !== undefined) this.clearTimer(this.timer);
        this.timer = undefined;
        if (this.showBlocked()) return Promise.resolve(false);
        if (this.running !== undefined) {
            if (drain) {
                this.drainRequested = true;
                this.clearDeadline();
            }
            return this.running;
        }
        this.clearDeadline();
        this.drainRequested = drain;
        const running = this.drain();
        this.running = running;
        void running.then(() => {
            if (this.running === running) this.running = undefined;
        });
        return running;
    }

    async blockId(paragraph: () => number, request: (rev: number, paragraph: number) => Promise<{ block_id: string; rev: number; patch: readonly NoteTextChange[] | null }>): Promise<string> {
        const result = await this.applyRemote(rev => request(rev, paragraph()));
        return result.block_id;
    }

    async restore(request: (rev: number) => Promise<{ rev: number; patch: readonly NoteTextChange[] | null }>): Promise<void> {
        await this.applyRemote(request);
    }

    private async applyRemote<T extends { rev: number; patch: readonly NoteTextChange[] | null }>(request: (rev: number) => Promise<T>): Promise<T> {
        if (this.running !== undefined || this.unanswered !== undefined || this.options.buffer.getText() !== this.savedText) throw new Error("The note changed. Save it and try again.");
        const text = this.savedText;
        this.options.buffer.beginSave();
        const operation = (async () => {
            try {
                const result = await request(this.rev);
                const savedText = applyPatch(text, result.patch ?? []);
                if (result.patch !== null) this.options.buffer.applyPatch(result.patch);
                this.rev = result.rev;
                this.savedText = savedText;
                return result;
            } finally {
                this.options.buffer.endSave();
            }
        })();
        const lock = operation.then(() => true, () => false);
        this.running = lock;
        try {
            return await operation;
        } finally {
            if (this.running === lock) this.running = undefined;
            if (this.options.buffer.getText() !== this.savedText) this.changed();
        }
    }

    async upload(text: string, save: (baseRev: number, text: string) => Promise<SaveNoteResult>): Promise<boolean> {
        if (!await this.saveNow() || this.stopped || this.showBlocked()) return false;
        const running = this.uploadSaved(text, save);
        this.running = running;
        try {
            return await running;
        } finally {
            if (this.running === running) this.running = undefined;
        }
    }

    snapshot(): { rev: number; text: string } {
        return { rev: this.rev, text: this.savedText };
    }

    isSaving(): boolean {
        return this.running !== undefined;
    }

    isOffline(): boolean {
        return this.offline;
    }

    async waitForPending(): Promise<void> {
        await this.running;
    }

    receive(expectedRev: number, rev: number, text: string, apply: () => void): boolean {
        if (this.stopped || this.running !== undefined || this.unanswered !== undefined || this.rev !== expectedRev || rev <= expectedRev) return false;
        apply();
        this.rev = rev;
        this.savedText = text;
        const updates = this.options.prepareUpdates?.() ?? [];
        if (this.preparedText() !== text || updates.length > 0) this.changed();
        else if (!this.showUnsaved()) this.options.onStatus("saved");
        return true;
    }

    stop(): void {
        this.visibility.stop();
        this.unsubscribeReconnect();
        this.stopped = true;
        this.clearRetry();
        if (this.timer !== undefined) this.clearTimer(this.timer);
        this.timer = undefined;
        this.clearDeadline();
    }

    private clearRetry(): void {
        if (this.retryTimer !== undefined) this.clearTimer(this.retryTimer);
        this.retryTimer = undefined;
    }

    private scheduleRetry(): void {
        if (this.stopped || this.suspended || this.retryTimer !== undefined) return;
        const originalDelay = this.retryDelay;
        const delay = this.visibility.visible() ? Math.min(originalDelay, 5_000) : originalDelay;
        this.retryDelay = Math.min(this.retryDelay * 2, 30_000);
        this.retryTimer = this.setTimer(() => {
            this.retryTimer = undefined;
            if (!this.visibility.visible() && originalDelay > delay) {
                this.retryTimer = this.setTimer(() => {
                    this.retryTimer = undefined;
                    void this.save(false);
                }, originalDelay - delay);
                return;
            }
            void this.save(false);
        }, delay);
    }

    private clearDeadline(): void {
        if (this.deadline !== undefined) this.clearTimer(this.deadline);
        this.deadline = undefined;
    }

    private preparedText(): string {
        return this.options.prepareText?.() ?? this.options.buffer.getText();
    }

    private async uploadSaved(text: string, save: (baseRev: number, text: string) => Promise<SaveNoteResult>): Promise<boolean> {
        const previous = this.options.buffer.getText();
        const baseRev = this.rev;
        this.options.buffer.beginSave();
        this.options.onStatus("saving");
        try {
            const result = await save(baseRev, text);
            if (this.stopped) return false;
            const savedText = applyPatch(text, result.patch ?? []);
            if (this.showBlocked()) {
                this.rev = result.rev;
                this.savedText = savedText;
                return false;
            }
            const patch = previous === text
                ? result.patch
                : previous === savedText ? null : [{ from: 0, to: previous.length, insert: savedText }];
            try {
                if (this.options.applySaveResult !== undefined) {
                    this.options.applySaveResult(previous, savedText, patch, result.conflicts, result.rejected_conflict_updates ?? []);
                } else if (patch !== null) {
                    this.options.buffer.applyPatch(patch);
                }
                this.rev = result.rev;
                this.savedText = savedText;
            } catch (error) {
                this.rev = result.rev;
                this.savedText = savedText;
                if (!await this.options.recoverSaveResult?.(error, previous, result.conflicts)) throw error;
            }
            this.options.onSaved?.(baseRev, this.rev);
            if (result.conflicts.length > 0) this.options.onConflicts(result.conflicts);
            if (this.preparedText() !== savedText) this.changed();
            else this.options.onStatus(this.options.buffer.getText() === savedText ? "saved" : "waiting");
            return true;
        } catch (error) {
            if (this.stopped || this.showBlocked()) return false;
            const message = error instanceof Error && error.message ? error.message : "Please try saving again.";
            this.options.onStatus("error", message);
            return false;
        } finally {
            this.options.buffer.endSave();
        }
    }

    private async drain(): Promise<boolean> {
        while (!this.stopped && !this.suspended) {
            if (this.showBlocked()) return false;
            const previous = this.unanswered;
            const replaying = previous !== undefined && (this.offline || this.replaySuperseded);
            const text = replaying ? previous.text : this.preparedText();
            const updates = replaying ? previous.updates : snapshotUpdates(this.options.prepareUpdates?.() ?? []);
            if (text === this.savedText && updates.length === 0 && previous === undefined) break;
            const operation: ActiveSave<TContext> = {
                sequence: ++this.sequence, baseRev: this.rev, baseText: this.savedText, text, updates, leaving: false,
                context: replaying ? previous.context : this.options.captureSave?.(text),
            };
            this.active = operation;
            this.options.buffer.beginSave();
            if (!this.offline) this.options.onStatus("saving");
            try {
                const editor = { id: this.editorId, seq: operation.sequence };
                const leaving = previous === undefined ? undefined : this.leavingRequest(operation, previous);
                const result = await this.timedSave(signal => leaving !== undefined && this.options.saveLeaving !== undefined
                    ? this.options.saveLeaving(operation.baseRev, leaving, updates, editor, signal)
                    : this.options.save(operation.baseRev, text, updates, editor, signal));
                if (this.isCurrent(operation)) {
                    this.unanswered = undefined;
                    this.offline = false;
                    this.replaySuperseded = false;
                    this.retryDelay = 1_000;
                    this.clearRetry();
                }
                const rebase = replaying && (result.patch !== null || result.conflicts.length > 0);
                const accepted = await this.acceptSave(operation, result, this.retryPredecessor, rebase);
                if (accepted === false) return false;
                if (accepted === "retry") {
                    if (rebase && result.conflicts.length > 0) this.options.onConflicts(result.conflicts);
                    this.unanswered = operation;
                    this.retryPredecessor = { operation, head: applyPatch(operation.text, result.patch ?? []) };
                    if (this.drainRequested) continue;
                    this.clearDeadline();
                    this.changed();
                    return false;
                }
                this.retryPredecessor = undefined;
            } catch (error) {
                return this.saveFailed(operation, error);
            } finally {
                this.finishOperation(operation);
            }
            if (this.suspended) return false;
            if (!this.drainRequested) {
                if (this.showBlocked()) return false;
                const dirty = this.preparedText() !== this.savedText || (this.options.prepareUpdates?.().length ?? 0) > 0;
                this.clearDeadline();
                if (dirty) this.changed();
                else {
                    if (this.timer !== undefined) this.clearTimer(this.timer);
                    this.timer = undefined;
                }
                if (this.showUnsaved()) return false;
                if (!dirty) this.options.onStatus("saved");
                return true;
            }
        }
        if (this.stopped || this.suspended || this.showUnsaved()) return false;
        this.options.onStatus("saved");
        return true;
    }

    private async saveLeaving(operation: ActiveSave<TContext>, leaving: LeavingSave, retryPredecessor?: RetryPredecessor<TContext>): Promise<boolean> {
        let saved = false;
        try {
            const result = await this.timedSave(signal => this.options.saveLeaving!(operation.baseRev, leaving, operation.updates, { id: this.editorId, seq: operation.sequence }, signal));
            if (this.isCurrent(operation)) {
                this.unanswered = undefined;
                this.offline = false;
                this.replaySuperseded = false;
                this.retryDelay = 1_000;
                this.clearRetry();
            }
            const accepted = await this.acceptSave(operation, result, retryPredecessor);
            if (accepted === "retry") {
                this.finishOperation(operation);
                const text = this.preparedText();
                const next: ActiveSave<TContext> = {
                    sequence: ++this.sequence, baseRev: this.rev, baseText: this.savedText,
                    text, updates: snapshotUpdates(this.options.prepareUpdates?.() ?? []), leaving: true,
                    context: this.options.captureSave?.(text),
                };
                this.options.buffer.beginSave();
                this.active = next;
                const predecessor = { operation, head: applyPatch(operation.text, result.patch ?? []) };
                return this.saveLeaving(next, this.leavingRequest(next, operation), predecessor);
            }
            saved = accepted;
            if (saved) this.retryPredecessor = undefined;
        } catch (error) {
            return this.saveFailed(operation, error);
        } finally {
            this.finishOperation(operation);
        }
        if (saved && this.drainRequested && !this.stopped && !this.suspended) return this.drain();
        return saved;
    }

    private leavingRequest(operation: ActiveSave<TContext>, previous: ActiveSave<TContext> | undefined): LeavingSave {
        return {
            base: textFingerprint(operation.baseText),
            change: singleTextChange(operation.baseText, operation.text),
            ...(previous !== undefined && previous.baseRev === operation.baseRev && previous.baseText === operation.baseText
                ? { inFlight: { seq: previous.sequence, change: singleTextChange(operation.baseText, previous.text) } }
                : {}),
        };
    }

    private async timedSave(request: (signal: AbortSignal) => Promise<SaveNoteResult>): Promise<SaveNoteResult> {
        const controller = new AbortController();
        let expired = false;
        const timer = this.setTimer(() => {
            expired = true;
            controller.abort();
        }, SAVE_TIMEOUT_MS);
        try {
            const result = await request(controller.signal);
            if (expired) throw new SaveTimeoutError();
            return result;
        } catch (error) {
            if (expired) throw new SaveTimeoutError();
            throw error;
        } finally {
            this.clearTimer(timer);
        }
    }

    private async acceptSave(operation: ActiveSave<TContext>, result: SaveNoteResult, retryPredecessor?: RetryPredecessor<TContext>, rebase = false): Promise<boolean | "retry"> {
        if (!this.isCurrent(operation)) return false;
        const savedText = applyPatch(operation.text, result.patch ?? []);
        const rejected = result.rejected_conflict_updates ?? [];
        const retry = await this.options.onUpdatesSaved?.(operation.updates, rejected);
        if (!this.isCurrent(operation)) return false;
        if (retry || rebase) return "retry";
        if (this.showBlocked()) {
            this.rev = result.rev;
            this.savedText = savedText;
            return false;
        }
        try {
            if (this.options.applySaveResult !== undefined) {
                this.options.applySaveResult(operation.text, savedText, result.patch, result.conflicts, rejected, retryPredecessor?.operation.text, retryPredecessor?.head, operation.context);
            } else if (result.patch !== null) {
                this.options.buffer.applyPatch(result.patch);
            }
            this.rev = result.rev;
            this.savedText = savedText;
        } catch (error) {
            this.rev = result.rev;
            this.savedText = savedText;
            if (!await this.options.recoverSaveResult?.(error, operation.text, result.conflicts)) throw error;
        }
        this.options.onSaved?.(operation.baseRev, this.rev);
        if (operation.updates.length > 0 || rejected.length > 0) {
            if (this.suspended) this.deferredUpdatesSettled = rejected;
            else await this.options.onUpdatesSettled?.(rejected);
        }
        if (!this.isCurrent(operation)) return false;
        if (result.conflicts.length > 0) this.options.onConflicts(result.conflicts);
        return true;
    }

    private async settleUpdates(rejected: readonly number[]): Promise<void> {
        try {
            await this.options.onUpdatesSettled?.(rejected);
        } catch (error) {
            if (this.stopped) return;
            const message = error instanceof Error && error.message ? error.message : "Please try saving again.";
            this.options.onStatus("error", message);
        }
    }

    private saveFailed(operation: ActiveSave<TContext>, error: unknown): false {
        if (!this.isCurrent(operation) || this.showBlocked()) return false;
        const message = error instanceof Error && error.message ? error.message : "Please try saving again.";
        if (error instanceof NotesOfflineError || error instanceof SaveTimeoutError) {
            this.unanswered ??= operation;
            this.offline = true;
            this.clearDeadline();
            if (this.timer !== undefined) this.clearTimer(this.timer);
            this.timer = undefined;
            this.options.onStatus("error", OFFLINE_MESSAGE);
            this.scheduleRetry();
            return false;
        }
        this.offline = false;
        this.retryDelay = 1_000;
        this.clearRetry();
        if (typeof error === "object" && error !== null && "code" in error && error.code === "superseded") {
            this.unanswered = operation;
            this.replaySuperseded = true;
            this.changed();
        } else this.options.onStatus("error", message);
        return false;
    }

    private isCurrent(operation: ActiveSave<TContext>): boolean {
        return !this.stopped && this.active === operation && this.sequence === operation.sequence;
    }

    private finishOperation(operation: ActiveSave<TContext>): void {
        if (this.active !== operation) return;
        this.active = undefined;
        this.options.buffer.endSave();
    }

    private showUnsaved(): boolean {
        const message = this.options.unsavedReason?.();
        if (message === undefined) return false;
        this.options.onStatus("error", message);
        return true;
    }

    private showBlocked(): boolean {
        const message = this.options.blockedReason?.();
        if (message === undefined) return false;
        this.clearDeadline();
        this.options.onStatus("error", message);
        return true;
    }
}

function snapshotUpdates(updates: readonly NoteConflictUpdate[]): NoteConflictUpdate[] {
    return updates.map(update => ({ ...update, foldIds: update.foldIds === undefined ? undefined : [...update.foldIds] }));
}

function sameUpdates(left: readonly NoteConflictUpdate[], right: readonly NoteConflictUpdate[]): boolean {
    return JSON.stringify(left) === JSON.stringify(right);
}

export function applyPatch(text: string, patch: readonly NoteTextChange[]): string {
    let position = 0;
    let result = "";
    for (const change of patch) {
        if (!Number.isInteger(change.from) || !Number.isInteger(change.to)
            || change.from < position || change.to < change.from || change.to > text.length
            || typeof change.insert !== "string") {
            throw new Error("The saved change could not be applied.");
        }
        result += text.slice(position, change.from) + change.insert;
        position = change.to;
    }
    return result + text.slice(position);
}
