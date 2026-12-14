import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type NotesView = "tree" | "split";

export function parseNotesView(value: unknown): NotesView {
    if (value !== "tree" && value !== "split") throw new Error("Invalid Notes view");
    return value;
}

// A missing or unreadable file means the default.
export function readNotesView(profilePath: string): NotesView {
    try {
        return parseNotesView(readFileSync(join(profilePath, "view-preference"), "utf8"));
    } catch {
        return "tree";
    }
}

export function writeNotesView(profilePath: string, view: NotesView): void {
    const path = join(profilePath, "view-preference");
    writeFileSync(`${path}.tmp`, view, { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
}
