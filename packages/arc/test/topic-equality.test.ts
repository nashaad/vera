import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArcStore } from "../src/index.ts";

function foldTopic(value: string): string {
    return value.replace(/[A-Z]/g, letter => letter.toLowerCase());
}

test("@core topic matching uses ASCII case folding and exact NUL values", () => {
    const dir = mkdtempSync(join(tmpdir(), "arc-topic-"));
    const store = openArcStore({ path: join(dir, "store.sqlite"), account: "crow", place: "ship" });
    try {
        const topics = ["", "Alpha", "aLPHa", "a%b", "A_B", "a\\b", "café", "CAFÉ", "café\0x", "abc", "abc\0x", "abc\0y", "abc\0longer", "\0x"];
        const tasks = topics.map((topic, i) => ({ topic, id: store.createTask({ title: `Task ${i}`, topic }).id }));
        for (const query of ["", "alpha", "A%B", "a_b", "A\\b", "café", "CAFÉ", "Café", "abc", "abc\0x", "ABC\0x", "abc\0y", "\0x", "\0z", "not found"]) {
            const expected = tasks.filter(task => query.includes("\0") ? task.topic === query : foldTopic(task.topic) === foldTopic(query)).map(task => task.id).sort();
            const actual = store.listTasks({ topic: query, limit: 200 }).items.map(task => task.id).sort();
            expect(actual).toEqual(expected);
            expect(store.countTasks({ topic: query }, "status").groups.reduce((sum, row) => sum + row.count, 0)).toBe(expected.length);
        }
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});
