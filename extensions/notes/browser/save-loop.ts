import type { NoteConflict, NoteTextChange, SaveNoteResult } from "../types.ts";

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
    readonly save: (baseRev: number, text: string) => Promise<SaveNoteResult>;
    readonly onStatus: (status: SaveStatus, message?: string) => void;
    readonly onConflicts: (conflicts: readonly NoteConflict[]) => void;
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

    constructor(private readonly options: SaveLoopOptions) {
        this.rev = options.rev;
        this.savedText = options.text;
        this.setTimer = options.setTimer ?? ((callback, milliseconds) => globalThis.setTimeout(callback, milliseconds));
        this.clearTimer = options.clearTimer ?? (timer => globalThis.clearTimeout(timer));
    }

    changed(): void {
        if (this.timer !== undefined) this.clearTimer(this.timer);
        this.options.onStatus("waiting");
        this.timer = this.setTimer(() => {
            this.timer = undefined;
            void this.saveNow();
        }, SAVE_DELAY_MS);
    }

    saveNow(): Promise<boolean> {
        if (this.timer !== undefined) this.clearTimer(this.timer);
        this.timer = undefined;
        if (this.running !== undefined) return this.running;
        const running = this.drain();
        this.running = running;
        void running.then(() => {
            if (this.running === running) this.running = undefined;
        });
        return running;
    }

    async upload(text: string, save: (baseRev: number, text: string) => Promise<SaveNoteResult>): Promise<boolean> {
        if (!await this.saveNow()) return false;
        const running = this.uploadSaved(text, save);
        this.running = running;
        try {
            return await running;
        } finally {
            if (this.running === running) this.running = undefined;
        }
    }

    private async uploadSaved(text: string, save: (baseRev: number, text: string) => Promise<SaveNoteResult>): Promise<boolean> {
        const previous = this.options.buffer.getText();
        this.options.buffer.beginSave();
        this.options.onStatus("saving");
        try {
            this.accept(await save(this.rev, text), text, previous);
            this.options.onStatus("saved");
            return true;
        } catch (error) {
            const message = error instanceof Error && error.message ? error.message : "Please try saving again.";
            this.options.onStatus("error", message);
            return false;
        } finally {
            this.options.buffer.endSave();
        }
    }

    private accept(result: SaveNoteResult, text: string, previous = text): void {
        const savedText = applyPatch(text, result.patch ?? []);
        if (previous !== text) {
            if (previous !== savedText) this.options.buffer.applyPatch([{ from: 0, to: previous.length, insert: savedText }]);
        } else if (result.patch !== null) this.options.buffer.applyPatch(result.patch);
        this.rev = result.rev;
        this.savedText = savedText;
        if (result.conflicts.length > 0) this.options.onConflicts(result.conflicts);
    }

    private async drain(): Promise<boolean> {
        while (this.options.buffer.getText() !== this.savedText) {
            const text = this.options.buffer.getText();
            this.options.buffer.beginSave();
            this.options.onStatus("saving");
            try {
                this.accept(await this.options.save(this.rev, text), text);
            } catch (error) {
                const message = error instanceof Error && error.message ? error.message : "Please try saving again.";
                this.options.onStatus("error", message);
                return false;
            } finally {
                this.options.buffer.endSave();
            }
        }
        this.options.onStatus("saved");
        return true;
    }
}

function applyPatch(text: string, patch: readonly NoteTextChange[]): string {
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
