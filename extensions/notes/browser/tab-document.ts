import { NotesApi } from "./api.ts";
import type { NoteConflict } from "../types.ts";

interface Snapshot {
    readonly text: string;
    readonly headRev: number;
    readonly version: number;
    readonly conflicts: readonly NoteConflict[];
}

// Serialize reads so a slow poll cannot supersede a read after a save.
export class TabDocument {
    private lastKey?: string;
    private snapshot?: Snapshot;
    private reading: Promise<void> = Promise.resolve();
    private imageVersion = 0;

    constructor(private readonly api: NotesApi, readonly id: string) {}

    read(): Promise<Snapshot> {
        const result = this.reading.then(() => this.load());
        this.reading = result.then(() => {}, () => {});
        return result;
    }

    private async load(): Promise<Snapshot> {
        const head = await this.api.head(this.id);
        const key = JSON.stringify([head.rev, head.conflict_version, head.image_version]);
        if (this.lastKey === key && this.snapshot) return this.snapshot;
        const [note, page] = await Promise.all([this.api.read(this.id), this.api.conflicts(this.id)]);
        this.imageVersion = head.image_version;
        this.lastKey = key;
        this.snapshot = {
            text: note.text, headRev: note.rev, conflicts: page.conflicts,
            version: (this.snapshot?.version ?? 0) + 1,
        };
        return this.snapshot;
    }

    save(base: number, text: string) { return this.api.save(this.id, base, text); }
    restore(rev: number) { return this.api.restore(this.id, rev); }
    resolve(conflict: number, choice: "mine" | "theirs" | "suggested") { return this.api.resolve(conflict, choice); }
    async history() { return (await this.api.history(this.id)).revisions; }
    image(path: string) {
        return /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(path) ? path : this.api.imageUrl(this.id, path, this.imageVersion);
    }
}

// The same-origin editor and title share the first write, including while it is in flight.
export interface DraftFrame extends HTMLIFrameElement {
    draftNote?: {
        id?: string;
        text: string;
        // Pass keep to create the note even while it is still blank.
        ensure(keep?: boolean): Promise<void>;
    };
}

export interface TabEditorWindow extends Window {
    noteTab?: {
        flush(): Promise<boolean>;
        context(): string;
        text(): string;
        dispose(): void;
    };
}
