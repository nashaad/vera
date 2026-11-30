import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newBlockId } from "../../../extensions/notes/store/block-id.ts";

test("generated block IDs are valid and distinct from current IDs", () => {
    const dir = mkdtempSync(join(tmpdir(), "notes-block-id-"));
    const database = new Database(join(dir, "notes.db"));
    try {
        database.exec("CREATE TABLE block_ids (doc TEXT, id TEXT)");
        let text = "paragraph";
        const ids = new Set<string>();
        for (let index = 0; index < 100; index++) {
            const id = newBlockId(database, "note", text);
            expect(id).toMatch(/^[a-z0-9]{6}$/);
            expect(ids.has(id)).toBe(false);
            ids.add(id);
            text += `\nparagraph ^${id}`;
        }
    } finally {
        database.close();
        rmSync(dir, { recursive: true, force: true });
    }
});
