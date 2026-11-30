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
            void this.saveNow();
        }, SAVE_DELAY_MS);
    }

    saveNow(): Promise<boolean> {
        if (this.stopped) return Promise.resolve(false);
        if (this.timer !== undefined) this.clearTimer(this.timer);
        this.timer = undefined;
        if (this.showBlocked()) return Promise.resolve(false);
        if (this.running !== undefined) return this.running;
        const running = this.drain();
        this.running = running;
        void running.then(() => {
            if (this.running === running) this.running = undefined;
        });
        return running;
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
