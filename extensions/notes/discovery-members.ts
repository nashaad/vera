import type { Database } from "bun:sqlite";

const BRANCH = "(WITH RECURSIVE branch(id) AS (SELECT ? UNION ALL SELECT f.id FROM note_folders f JOIN branch b ON f.parent=b.id) SELECT id FROM branch)";

// A few matching notes are read through `table` and sorted; many are found by walking the sort index and probing `table`.
export function docCondition(db: Database, table: string, where: string, bindings: readonly string[], offset: number): string {
    const total = db.query<{ seq: number | null }, []>("SELECT max(seq) AS seq FROM documents").get()?.seq ?? 0;
    const enough = Math.ceil(Math.sqrt((offset + 51) * total)) + 1;
    const matches = db
        .query<{ n: number }, (string | number)[]>(`SELECT count(*) AS n FROM (SELECT 1 FROM ${table} WHERE ${where} LIMIT ?)`)
        .get(...bindings, enough)!.n;
    return matches >= enough
        ? `EXISTS(SELECT 1 FROM ${table} x WHERE x.doc=d.id AND x.${where})`
        : `d.id IN (SELECT doc FROM ${table} WHERE ${where})`;
}

export function memberCondition(db: Database, folder: string, descendants: boolean, offset: number): string {
    return docCondition(db, "note_membership", descendants ? `folder IN ${BRANCH}` : "folder = ?", [folder], offset);
}
