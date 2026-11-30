import type { NoteConflict, NoteConflictUpdate, NoteTextChange, SaveNoteResult } from "../types.ts";

export type SaveStatus = "saved" | "waiting" | "saving" | "error";

export interface SaveBuffer {
    getText(): string;
    beginSave(): void;
    applyPatch(patch: readonly NoteTextChange[]): void;
    endSave(): void;
}

export interface SaveLoopOptions {
    readonly rev: number;
    readonly text: string;
    readonly buffer: SaveBuffer;
    readonly save: (baseRev: number, text: string, updates: readonly NoteConflictUpdate[]) => Promise<SaveNoteResult>;
    readonly onStatus: (status: SaveStatus, message?: string) => void;
    readonly onConflicts: (conflicts: readonly NoteConflict[]) => void;
    readonly prepareText?: () => string;
    readonly prepareUpdates?: () => readonly NoteConflictUpdate[];
    readonly onUpdatesSaved?: (updates: readonly NoteConflictUpdate[], rejected: readonly number[]) => void | Promise<void>;
    readonly onUpdatesSettled?: (rejected: readonly number[]) => void | Promise<void>;
    readonly blockedReason?: () => string | undefined;
    readonly unsavedReason?: () => string | undefined;
    readonly applySaveResult?: (sent: string, saved: string, patch: readonly NoteTextChange[] | null, conflicts: readonly NoteConflict[], rejected: readonly number[]) => void;
    readonly onSaved?: (baseRev: number, rev: number) => void;
    readonly setTimer?: (callback: () => void, milliseconds: number) => ReturnType<typeof setTimeout>;
    readonly clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
}

const SAVE_DELAY_MS = 800;

export class SaveLoop {
    private rev: number;
    private savedText: string;
    private timer: ReturnType<typeof setTimeout> | undefined;
    private running: Promise<boolean> | undefined;
    private drainRequested = false;
    private readonly setTimer: NonNullable<SaveLoopOptions["setTimer"]>;
    private readonly clearTimer: NonNullable<SaveLoopOptions["clearTimer"]>;
    private stopped = false;

    constructor(private readonly options: SaveLoopOptions) {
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
        if (this.stopped) return;
        if (this.timer !== undefined) this.clearTimer(this.timer);
        this.timer = undefined;
        if (this.showBlocked()) return;
        this.options.onStatus("waiting");
        this.timer = this.setTimer(() => {
            this.timer = undefined;
            if (this.running === undefined) void this.saveNow();
        }, SAVE_DELAY_MS);
    }

    saveNow(): Promise<boolean> {
        return this.save(true);
    }

    saveForPoll(): Promise<boolean> {
        return this.save(false);
    }

    private save(drain: boolean): Promise<boolean> {
        if (this.stopped) return Promise.resolve(false);
        if (this.timer !== undefined) this.clearTimer(this.timer);
        this.timer = undefined;
        if (this.showBlocked()) return Promise.resolve(false);
        if (this.running !== undefined) {
            if (drain) this.drainRequested = true;
            return this.running;
        }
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
        if (this.running !== undefined || this.options.buffer.getText() !== this.savedText) throw new Error("The note changed. Save it and try again.");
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

    receive(expectedRev: number, rev: number, text: string, apply: () => void): boolean {
        if (this.stopped || this.running !== undefined || this.rev !== expectedRev || rev <= expectedRev) return false;
        apply();
        this.rev = rev;
        this.savedText = text;
        const updates = this.options.prepareUpdates?.() ?? [];
        if (this.preparedText() !== text || updates.length > 0) this.changed();
        else if (!this.showUnsaved()) this.options.onStatus("saved");
        return true;
    }

    stop(): void {
        this.stopped = true;
        if (this.timer !== undefined) this.clearTimer(this.timer);
        this.timer = undefined;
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
            if (this.options.applySaveResult !== undefined) {
                this.options.applySaveResult(previous, savedText, patch, result.conflicts, result.rejected_conflict_updates ?? []);
            } else if (patch !== null) {
                this.options.buffer.applyPatch(patch);
            }
            this.rev = result.rev;
            this.savedText = savedText;
            this.options.onSaved?.(baseRev, result.rev);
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
        while (!this.stopped) {
            if (this.showBlocked()) return false;
            const text = this.preparedText();
            const updates = (this.options.prepareUpdates?.() ?? []).map(update => ({
                ...update, foldIds: update.foldIds === undefined ? undefined : [...update.foldIds],
            }));
            if (text === this.savedText && updates.length === 0) break;
            const baseRev = this.rev;
            this.options.buffer.beginSave();
            this.options.onStatus("saving");
            try {
                const result = await this.options.save(baseRev, text, updates);
                if (this.stopped) return false;
                const savedText = applyPatch(text, result.patch ?? []);
                const rejected = result.rejected_conflict_updates ?? [];
                await this.options.onUpdatesSaved?.(updates, rejected);
                if (this.stopped) return false;
                if (this.showBlocked()) {
                    this.rev = result.rev;
                    this.savedText = savedText;
                    return false;
                }
                if (this.options.applySaveResult !== undefined) {
                    this.options.applySaveResult(text, savedText, result.patch, result.conflicts, rejected);
                } else if (result.patch !== null) {
                    this.options.buffer.applyPatch(result.patch);
                }
                this.rev = result.rev;
                this.savedText = savedText;
                this.options.onSaved?.(baseRev, result.rev);
                if (updates.length > 0 || rejected.length > 0) await this.options.onUpdatesSettled?.(rejected);
                if (this.stopped) return false;
                if (result.conflicts.length > 0) this.options.onConflicts(result.conflicts);
            } catch (error) {
                if (this.stopped || this.showBlocked()) return false;
                const message = error instanceof Error && error.message ? error.message : "Please try saving again.";
                this.options.onStatus("error", message);
                return false;
            } finally {
                this.options.buffer.endSave();
            }
            if (!this.drainRequested) {
                if (this.showBlocked()) return false;
                const dirty = this.preparedText() !== this.savedText || (this.options.prepareUpdates?.().length ?? 0) > 0;
                if (dirty) this.changed();
                if (this.showUnsaved()) return false;
                if (!dirty) this.options.onStatus("saved");
                return true;
            }
        }
        if (this.stopped || this.showUnsaved()) return false;
        this.options.onStatus("saved");
        return true;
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
        this.options.onStatus("error", message);
        return true;
    }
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
