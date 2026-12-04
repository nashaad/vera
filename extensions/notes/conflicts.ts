import type { Database } from "bun:sqlite";
import { NotesRefusal } from "./store/refusal.ts";
import { conflictLines as lines, locateConflict } from "./conflict-anchor.ts";
import { liftIds } from "./core/ids.ts";
import { recordRestoredNoteIds } from "./id-records.ts";
import { syncImageLinks } from "./image-links.ts";
import { noteBytes } from "./limits.ts";
import { rebuildNoteRevision } from "./revisions.ts";
import { blockIdsChanged, indexSource, pruneDeletedIds, refreshTitle } from "./store/refs.ts";
import { duplicatedTitle, requireNote, writeRevision } from "./writes.ts";
import type { ConflictPage, ConflictPageOptions, NoteConflict, ResolveConflictInput, ResolveConflictResult } from "./types.ts";

export class ConflictChangedError extends Error {
    readonly code = "paragraph_changed";
    constructor(readonly currentText: string) {
        super("conflict paragraph changed");
        this.name = "ConflictChangedError";
    }
}

export class ConflictUnanchoredError extends Error {
    readonly code = "conflict_unanchored";
    constructor() {
        super("conflict has no anchor");
        this.name = "ConflictUnanchoredError";
    }
}

export class ConflictNotFoundError extends Error {
    readonly code = "conflict_not_found";
    constructor() { super("conflict not found"); this.name = "ConflictNotFoundError"; }
}

export class ConflictAlreadyResolvedError extends Error {
    readonly code = "conflict_already_resolved";
    constructor() { super("conflict already resolved"); this.name = "ConflictAlreadyResolvedError"; }
}

const columns = "id, doc, rev, at, block_id AS blockId, kept, base, mine, suggested, author, kept_author AS keptAuthor, state, created_at AS createdAt";

export function listConflicts(database: Database, id: string, options: ConflictPageOptions): ConflictPage {
    if (options.state !== "open" && options.state !== "resolved") throw new NotesRefusal("invalid conflict state", 400);
    if (options.before !== undefined && (!Number.isSafeInteger(options.before) || options.before <= 0)) throw new NotesRefusal("invalid conflict cursor", 400);
    if (options.limit !== undefined && (!Number.isSafeInteger(options.limit) || options.limit <= 0)) throw new NotesRefusal("page limit must be a positive integer", 400);
    const params: (string | number)[] = [id];
    let cursor = "";
    if (options.state === "resolved" && options.before !== undefined) { cursor = "AND id < ?"; params.push(options.before); }
    const limit = options.state === "open" ? null : Math.min(options.limit ?? 50, 50);
    if (limit !== null) params.push(limit + 1);
    const rows = database.query<NoteConflict, (string | number)[]>(
        `SELECT ${columns} FROM conflicts WHERE doc = ? AND folded_into IS NULL AND state ${options.state === "open" ? "= 'open'" : "!= 'open'"} ${cursor} ORDER BY id DESC ${limit === null ? "" : "LIMIT ?"}`,
    ).all(...params);
    const conflicts = limit === null ? rows : rows.slice(0, limit);
    return { conflicts, nextBefore: limit !== null && rows.length > limit ? conflicts[conflicts.length - 1]!.id : null };
}

export function resolveConflict(database: Database, input: ResolveConflictInput): ResolveConflictResult {
    const resolve = database.transaction((): ResolveConflictResult => {
        const conflict = database.query<NoteConflict, [number]>(`SELECT ${columns} FROM conflicts WHERE id = ?`).get(input.conflict);
        if (!conflict) throw new ConflictNotFoundError();
        if (conflict.state !== "open") throw new ConflictAlreadyResolvedError();
        if (!["theirs", "mine", "suggested", "edited"].includes(input.choice)) throw new NotesRefusal("invalid conflict choice", 400);
        const note = requireNote(database, conflict.doc);
        if (input.choice === "theirs") {
            database.query("UPDATE conflicts SET state = 'theirs' WHERE id = ? OR folded_into = ?").run(conflict.id, conflict.id);
            return {};
        }
        const at = conflict.at;
        if (at == null) throw new ConflictUnanchoredError();
        if (input.choice === "edited" && input.text === undefined) throw new NotesRefusal("edited conflict requires text", 400);
        if (input.choice === "suggested" && conflict.suggested === null) throw new NotesRefusal("conflict has no suggestion", 409);
        const mapped = locateConflict(conflict, rebuildNoteRevision(database, note, conflict.rev), note.text);
        if (mapped === undefined) throw new ConflictChangedError("");
        const kept = lines(conflict.kept);
        if (mapped.touched || (mapped.count !== 0 && mapped.currentText !== kept.join("\n"))) throw new ConflictChangedError(mapped.currentText);
        let replacement = input.choice === "mine" ? conflict.mine : input.choice === "suggested" ? conflict.suggested! : input.text!;
        if (kept.length === 0 && replacement !== "" && conflict.blockId != null) {
            const existing = liftIds(note.text).ids.some((item) => item.id === conflict.blockId);
            const replacementIds = liftIds(replacement).ids;
            if (existing || replacementIds.some((item) => item.id !== conflict.blockId)) throw new ConflictChangedError("");
            if (!replacementIds.some((item) => item.id === conflict.blockId)) replacement += ` ^${conflict.blockId}`;
        }
        const raw = note.text === "" ? [] : note.text.split("\n");
        const nearby = raw[mapped.index] ?? raw[mapped.index - 1] ?? "";
        const crlf = nearby.endsWith("\r");
        const incoming = lines(replacement).map((line, index, values) => {
            const needsEnding = index < values.length - 1 || mapped.index + kept.length < raw.length;
            return line + (crlf && needsEnding ? "\r" : "");
        });
        raw.splice(mapped.index, kept.length, ...incoming);
        if (raw.length > 0 && !note.text.endsWith("\n") && raw[raw.length - 1]!.endsWith("\r")) raw[raw.length - 1] = raw[raw.length - 1]!.slice(0, -1);
        const text = raw.join("\n");
        const now = input.now ?? Date.now();
        const rev = text === note.text ? note.headRev : writeRevision(database, note, text, noteBytes(text), note.headRev, input.author, "save", now);
        if (text !== note.text) {
            syncImageLinks(database, note.id, text, now);
            recordRestoredNoteIds(database, note.id, rev, note.text, text);
        }
        indexSource(database, note.id, text);
        if (blockIdsChanged(note.text, text) && duplicatedTitle(database, note.title)) refreshTitle(database, note.title);
        pruneDeletedIds(database);
        database.query("UPDATE conflicts SET state = ? WHERE id = ? OR folded_into = ?").run(input.choice, conflict.id, conflict.id);
        return { rev };
    });
    return resolve.immediate();
}
