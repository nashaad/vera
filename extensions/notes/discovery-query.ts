import { indexVectorBatch, vectorCandidates, vectorWords } from "./discovery-vectors.ts";
import type { Database } from "bun:sqlite";
import { isDiscoverySort, type DiscoverySort } from "./discovery-sort.ts";
import { SEARCH_LIMIT_MESSAGE, searchWords } from "./search-query.ts";
import { folderPath } from "./discovery-library.ts";
import { docCondition, memberCondition } from "./discovery-members.ts";
import { NotesRefusal } from "./store/refusal.ts";
import type { DiscoveryNote } from "./types.ts";

// The id tiebreak runs in the sort's direction so each order is one walk of its index.
const ordering: Record<DiscoverySort, string> = {
    relevance: "d.updated_at DESC,d.id DESC",
    titleAsc: "d.title COLLATE NOCASE ASC,d.id ASC",
    titleDesc: "d.title COLLATE NOCASE DESC,d.id DESC",
    sizeAsc: "d.bytes ASC,d.id ASC",
    sizeDesc: "d.bytes DESC,d.id DESC",
    modifiedDesc: "d.updated_at DESC,d.id DESC",
    modifiedAsc: "d.updated_at ASC,d.id ASC",
    createdDesc: "d.created_at DESC,d.id DESC",
    createdAsc: "d.created_at ASC,d.id ASC",
};

export function discoveryQuery(db: Database, input: Record<string, unknown>) {
    indexPending(db, input);
    const query = input.query ?? "";
    if (typeof query !== "string") throw new NotesRefusal("Invalid query", 400);
    const terms = searchWords(query);
    if (!terms) throw new NotesRefusal(SEARCH_LIMIT_MESSAGE, 400);
    const titled = input.title ?? "";
    if (typeof titled !== "string" || titled.length > 240) throw new NotesRefusal("Invalid title filter", 400);
    const titleTerms = searchWords(titled);
    if (!titleTerms) throw new NotesRefusal(SEARCH_LIMIT_MESSAGE, 400);
    const offset = input.offset ?? 0;
    if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0)
        throw new NotesRefusal("Invalid page", 400);
    if (input.saveSort !== undefined) {
        if (!isDiscoverySort(input.saveSort)) throw new NotesRefusal("Invalid sort", 400);
        db.query(
            "INSERT INTO discovery_preference VALUES(1,?) ON CONFLICT(id) DO UPDATE SET sort=excluded.sort",
        ).run(input.saveSort);
    }
    const preferred = db
        .query<{ sort: string }, []>("SELECT sort FROM discovery_preference WHERE id=1")
        .get()?.sort;
    const sort = isDiscoverySort(input.sort) ? input.sort : isDiscoverySort(preferred) ? preferred : "relevance";
    const conditions = ["d.deleted_at IS NULL"];
    const bindings: (number | string)[] = [];
    if (input.folder !== undefined) {
        if (typeof input.folder !== "string") throw new NotesRefusal("Invalid folder", 400);
        if (input.folder === "") {
            if (!input.descendants)
                conditions.push("NOT EXISTS(SELECT 1 FROM note_membership m WHERE m.doc=d.id)");
        } else {
            conditions.push(memberCondition(db, input.folder, input.descendants === true, offset));
            bindings.push(input.folder);
        }
    }
    if ("filters" in input) throw new NotesRefusal("Filters go at the top level of the request", 400);
    for (const key of ["include", "exclude"]) {
        const tags = input[key];
        if (tags === undefined) continue;
        if (!Array.isArray(tags) || tags.length > 32 || tags.some((t) => typeof t !== "string" || t.length > 120))
            throw new NotesRefusal("Invalid tags", 400);
        if (tags.length) {
            const where = "tag IN (" + tags.map(() => "?").join(",") + ")";
            conditions.push(
                key === "exclude"
                    ? "NOT EXISTS(SELECT 1 FROM note_tags x WHERE x.doc=d.id AND x." + where + ")"
                    : docCondition(db, "note_tags", where, tags, offset),
            );
            bindings.push(...tags);
        }
    }
    for (const [key, expression] of Object.entries({
        minBytes: "d.bytes >= ?",
        maxBytes: "d.bytes <= ?",
        modifiedFrom: "d.updated_at >= ?",
        modifiedBefore: "d.updated_at < ?",
    })) {
        const value = input[key];
        if (value === undefined) continue;
        if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
            throw new NotesRefusal("Invalid filter bound", 400);
        conditions.push(expression);
        bindings.push(value);
    }
    const vector = terms.length > 0 && input.method === "semantic";
    const searching = terms.length > 0 || titleTerms.length > 0;
    const matched = searching && !vector;
    if (vector) bindings.unshift(JSON.stringify(vectorWords(query).slice(0, 32)));
    const phrase = (words: readonly string[]) => words.map((term) => '"' + term.replaceAll('"', '""') + '"*').join(" AND ");
    if (matched) {
        const column = input.field === "title" ? "title" : input.field === "text" ? "text" : "";
        const parts = terms.length ? [column ? column + " : (" + phrase(terms) + ")" : phrase(terms)] : [];
        if (titleTerms.length) parts.push("title : (" + phrase(titleTerms) + ")");
        conditions.push("notes_fts MATCH ?");
        bindings.push(parts.join(" AND "));
    } else if (vector && titleTerms.length) {
        conditions.push("d.seq IN (SELECT rowid FROM notes_fts WHERE notes_fts MATCH ?)");
        bindings.push("title : (" + phrase(titleTerms) + ")");
    }
    const order =
        (terms.length > 0 || matched) && sort === "relevance"
            ? vector
                ? "v.similarity DESC,d.id"
                : "bm25(notes_fts,8,1),d.id"
            : ordering[sort];
    const pinned = input.pinned === true;
    const rows = db
        .query<DiscoveryNote, (string | number)[]>(
            `
        SELECT d.id,d.title,d.kind,d.head_rev AS headRev,d.bytes,d.created_at AS createdAt,
            d.updated_at AS updatedAt,d.deleted_at AS deletedAt,
            ${matched ? "snippet(notes_fts,-1,'⟦','⟧','…',16)" : "substr(d.text,1,125)"} AS snippet,
            (SELECT folder FROM note_membership WHERE doc=d.id) AS folder
            ${pinned ? ",EXISTS(SELECT 1 FROM note_pins p WHERE p.kind='note' AND p.id=d.id) AS pinned" : ""}
        FROM documents d ${vector ? "JOIN (" + vectorCandidates + ") v ON v.doc=d.id" : matched ? "JOIN notes_fts ON notes_fts.rowid=d.seq" : ""}
        WHERE ${conditions.join(" AND ")} ORDER BY ${order} LIMIT 51 OFFSET ?`,
        )
        .all(...bindings, offset);
    const notes = rows.slice(0, 50);
    if (pinned) {
        for (const note of notes) note.pinned = (note.pinned as unknown as number) === 1;
    }
    if (input.paths === true) {
        const paths = new Map<string, string>();
        for (const note of notes) {
            if (note.folder === null) continue;
            if (!paths.has(note.folder)) paths.set(note.folder, folderPath(db, note.folder).map((step) => step.title).join(" / "));
            note.path = paths.get(note.folder);
        }
    }
    return { notes, nextOffset: rows.length > 50 ? offset + 50 : null, sort };
}

function indexPending(db: Database, input: Record<string, unknown>) {
    if (input.method === "semantic" && indexVectorBatch(db))
        throw new NotesRefusal("Indexing notes. Retry semantic search shortly.", 409);
}
