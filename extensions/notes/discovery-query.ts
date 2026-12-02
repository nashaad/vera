import { indexVectorBatch, vectorCandidates, vectorWords } from "./discovery-vectors.ts";
import type { Database } from "bun:sqlite";
import { isDiscoverySort, type DiscoverySort } from "./discovery-sort.ts";
import { SEARCH_LIMIT_MESSAGE, searchWords } from "./search-query.ts";
import { NotesRefusal } from "./store/refusal.ts";
import type { NoteSummary } from "./types.ts";

const ordering: Record<DiscoverySort, string> = {
    relevance: "d.updated_at DESC",
    titleAsc: "d.title COLLATE NOCASE ASC",
    titleDesc: "d.title COLLATE NOCASE DESC",
    sizeAsc: "d.bytes ASC",
    sizeDesc: "d.bytes DESC",
    modifiedDesc: "d.updated_at DESC",
    modifiedAsc: "d.updated_at ASC",
    createdDesc: "d.created_at DESC",
    createdAsc: "d.created_at ASC",
};

export function discoveryQuery(db: Database, input: Record<string, unknown>) {
    indexPending(db, input);
    const query = input.query ?? "";
    if (typeof query !== "string") throw new NotesRefusal("Invalid query", 400);
    const terms = searchWords(query);
    if (!terms) throw new NotesRefusal(SEARCH_LIMIT_MESSAGE, 400);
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
            conditions.push(
                input.descendants
                    ? "d.id IN (WITH RECURSIVE branch(id) AS (SELECT ? UNION ALL SELECT f.id FROM note_folders f JOIN branch b ON f.parent=b.id) SELECT doc FROM note_membership WHERE folder IN branch)"
                    : "d.id IN (SELECT doc FROM note_membership WHERE folder=?)",
            );
            bindings.push(input.folder);
        }
    }
    for (const key of ["include", "exclude"]) {
        const tags = input[key];
        if (tags === undefined) continue;
        if (!Array.isArray(tags) || tags.length > 32 || tags.some((t) => typeof t !== "string" || t.length > 120))
            throw new NotesRefusal("Invalid tags", 400);
        if (tags.length) {
            conditions.push(
                (key === "exclude" ? "NOT " : "") +
                    "EXISTS(SELECT 1 FROM note_tags t WHERE t.doc=d.id AND t.tag IN (" +
                    tags.map(() => "?").join(",") +
                    "))",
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
    const searching = terms.length > 0;
    const vector = searching && input.method === "semantic";
    if (vector) bindings.unshift(JSON.stringify(vectorWords(query).slice(0, 32)));
    if (searching && !vector) {
        const expression = terms.map((term) => '"' + term.replaceAll('"', '""') + '"*').join(" AND ");
        const column = input.field === "title" ? "title" : input.field === "text" ? "text" : "";
        conditions.push("notes_fts MATCH ?");
        bindings.push(column ? column + " : (" + expression + ")" : expression);
    }
    const order =
        searching && sort === "relevance"
            ? vector
                ? "v.similarity DESC"
                : "bm25(notes_fts,8,1)"
            : ordering[sort];
    const rows = db
        .query<NoteSummary, (string | number)[]>(
            `
        SELECT d.id,d.title,d.kind,d.head_rev AS headRev,d.bytes,d.created_at AS createdAt,
            d.updated_at AS updatedAt,d.deleted_at AS deletedAt,
            ${searching && !vector ? "snippet(notes_fts,-1,'⟦','⟧','…',16)" : "substr(d.text,1,125)"} AS snippet
        FROM documents d ${vector ? "JOIN (" + vectorCandidates + ") v ON v.doc=d.id" : searching ? "JOIN notes_fts ON notes_fts.rowid=d.seq" : ""}
        WHERE ${conditions.join(" AND ")} ORDER BY ${order},d.id LIMIT 51 OFFSET ?`,
        )
        .all(...bindings, offset);
    return { notes: rows.slice(0, 50), nextOffset: rows.length > 50 ? offset + 50 : null, sort };
}

function indexPending(db: Database, input: Record<string, unknown>) {
    if (input.method === "semantic" && indexVectorBatch(db))
        throw new NotesRefusal("Indexing notes. Retry semantic search shortly.", 409);
}
