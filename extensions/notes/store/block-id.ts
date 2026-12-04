import { randomBytes } from "node:crypto";
import type { Database } from "bun:sqlite";
import { liftIds } from "../core/ids.ts";

const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

export function newBlockId(database: Database, doc: string, text: string): string {
    const present = new Set(liftIds(text).ids.map((item) => item.id));
    const historical = database.query<{ found: number }, [string, string]>(
        "SELECT 1 AS found FROM block_ids WHERE doc = ? AND id = ?",
    );
    for (;;) {
        let id = "";
        while (id.length < 6) {
            for (const value of randomBytes(8)) {
                if (value >= 252) continue;
                id += ALPHABET[value % ALPHABET.length];
                if (id.length === 6) break;
            }
        }
        if (!present.has(id) && !historical.get(doc, id)) return id;
    }
}
