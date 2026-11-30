import type { NoteCursor, NoteDocument, NoteLiveChanges, NoteRevision, NoteSummary, SaveNoteResult } from "../types.ts";
import type { ImportFiles } from "./import-files.ts";

export interface HistoryPage {
    readonly revisions: readonly NoteRevision[];
    readonly next_before: number | null;
}

export interface NoteListing {
    readonly notes: readonly NoteSummary[];
    readonly next_cursor: NoteCursor | null;
}

export interface NoteContent {
    readonly rev: number;
    readonly title: string;
    readonly text: string;
}

export interface UploadResult {
    readonly note: { readonly id: string };
    readonly result?: SaveNoteResult;
}

export interface EditorIdentity {
    readonly extensionId: string;
    readonly pageId: string;
}

export interface EditorPage extends EditorIdentity {
    readonly title: string;
}

function identity(value: unknown): EditorIdentity | null {
    if (value === null) return null;
    if (typeof value !== "object" || value === null || !("extensionId" in value) || !("pageId" in value)
        || typeof value.extensionId !== "string" || !value.extensionId || typeof value.pageId !== "string" || !value.pageId) {
        throw new Error("Invalid editor identity.");
    }
    return { extensionId: value.extensionId, pageId: value.pageId };
}

export class NotesApi {
    constructor(private readonly prefix: string) {}

    list(query: string, cursor: NoteCursor | null): Promise<NoteListing> {
        return this.request("list", { query, cursor, limit: 50 });
    }

    read(id: string): Promise<NoteContent> {
        return this.request("read", { id });
    }

    create(): Promise<NoteDocument> {
        return this.request("create", { title: "Untitled note", text: "" });
    }

    rename(id: string, title: string): Promise<NoteDocument> {
        return this.request("rename", { id, title });
    }

    save(id: string, baseRev: number, text: string): Promise<SaveNoteResult> {
        return this.request("save", { id, base_rev: baseRev, text });
    }

    imageUrl(id: string, path: string, version: number): string {
        return `${this.prefix}image?${new URLSearchParams({ doc: id, path, version: String(version) })}`;
    }

    exportUrl(id: string): string {
        return `${this.prefix}export?${new URLSearchParams({ doc: id })}`;
    }

    async upload(files: ImportFiles, target?: { readonly doc: string; readonly baseRev: number }): Promise<UploadResult> {
        const started = await this.request<{ uploadId: string }>("upload-start", {
            ...target,
            name: files.name,
            sourcePath: files.sourcePath,
            textSize: files.textSize,
            images: files.images.map(({ path, file }) => ({ path, name: file.name, size: file.size })),
        });
        let finished = false;
        try {
            for (const { path, file } of files.images) {
                const query = new URLSearchParams({ upload: started.uploadId, path });
                const response = await fetch(`${this.prefix}upload-image?${query}`, {
                    method: "POST",
                    headers: { "content-type": "application/octet-stream" },
                    body: file,
                });
                await this.check(response);
            }
            const result = await this.request<UploadResult>("upload-finish", { uploadId: started.uploadId, text: files.text });
            finished = true;
            return result;
        } finally {
            if (!finished) await this.request("upload-abort", { uploadId: started.uploadId }).catch(() => {});
        }
    }

    async editors(): Promise<readonly EditorPage[]> {
        const pages: EditorPage[] = [];
        let offset = 0;
        while (pages.length < 200) {
            const response = await fetch(`${this.prefix}editors?offset=${offset}&limit=100`);
            if (!response.ok) throw new Error("Could not list editors.");
            const value: unknown = await response.json();
            if (typeof value !== "object" || value === null || !("pages" in value) || !Array.isArray(value.pages)
                || value.pages.length > 100 || !("nextOffset" in value)) throw new Error("Invalid editor list.");
            for (const item of value.pages) {
                const id = identity(item);
                if (id === null || typeof item.title !== "string" || !item.title) throw new Error("Invalid editor list.");
                if (pages.length >= 200) throw new Error("Too many editors.");
                pages.push({ ...id, title: item.title });
            }
            if (value.nextOffset === null) return pages;
            if (!Number.isSafeInteger(value.nextOffset) || (value.nextOffset as number) <= offset
                || value.nextOffset !== offset + value.pages.length || pages.length >= 200) throw new Error("Invalid or oversized editor list.");
            offset = value.nextOffset as number;
        }
        throw new Error("Too many editors.");
    }

    async editorDefault(): Promise<EditorIdentity | null> {
        const response = await fetch(`${this.prefix}editor-default`);
        if (!response.ok) throw new Error("Could not read the default editor.");
        const value: unknown = await response.json();
        if (typeof value !== "object" || value === null || !("editor" in value)) throw new Error("Invalid default editor.");
        return identity(value.editor);
    }

    async setEditorDefault(editor: EditorIdentity | null): Promise<void> {
        const response = await fetch(`${this.prefix}editor-default`, {
            method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(editor),
        });
        if (!response.ok) throw new Error("Could not save the default editor.");
        const value: unknown = await response.json();
        if (typeof value !== "object" || value === null || !("editor" in value)) throw new Error("Invalid default editor.");
        const saved = identity(value.editor);
        if (saved?.extensionId !== editor?.extensionId || saved?.pageId !== editor?.pageId) throw new Error("Default editor was not saved.");
    }

    head(id: string): Promise<{ rev: number; image_version: number }> {
        return this.request("head", { id });
    }

    changes(id: string, from: number): Promise<NoteLiveChanges> {
        return this.request("changes", { id, from });
    }

    history(id: string, before?: number): Promise<HistoryPage> {
        return this.request("history", before === undefined ? { id, limit: 50 } : { id, before, limit: 50 });
    }

    revision(id: string, rev: number): Promise<{ readonly text: string }> {
        return this.request("revision", { id, rev });
    }

    restore(id: string, rev: number): Promise<{ readonly rev: number }> {
        return this.request("restore", { id, rev });
    }

    private async request<T>(name: string, body: object): Promise<T> {
        const response = await fetch(`${this.prefix}${name}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
        });
        return await this.check(response) as T;
    }

    private async check(response: Response): Promise<unknown> {
        const result: unknown = await response.json().catch(() => undefined);
        if (!response.ok) {
            const error = result !== null && typeof result === "object" && "error" in result ? result.error : undefined;
            throw new Error(typeof error === "string" && error ? error : `Notes request failed (${response.status}).`);
        }
        return result;
    }
}
