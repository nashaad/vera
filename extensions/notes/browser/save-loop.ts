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

    private async drain(): Promise<boolean> {
        while (this.options.buffer.getText() !== this.savedText) {
            const text = this.options.buffer.getText();
            this.options.buffer.beginSave();
            this.options.onStatus("saving");
            try {
                const result = await this.options.save(this.rev, text);
                const savedText = applyPatch(text, result.patch ?? []);
                if (result.patch !== null) this.options.buffer.applyPatch(result.patch);
                this.rev = result.rev;
                this.savedText = savedText;
                if (result.conflicts.length > 0) this.options.onConflicts(result.conflicts);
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
