import { expect, test } from "bun:test";
import { appendFile, mkdtemp, open, rename, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSessionReversePage, type ReverseSessionCursor } from "../../src/store/session-reverse-page.ts";
import { SessionStore } from "../../src/store/session-store.ts";

async function fixture(): Promise<{ root: string; store: SessionStore }> {
    const root = await mkdtemp(join(tmpdir(), "vera-reverse-page-"));
    let id = 0;
    const store = await SessionStore.create(join(root, "session.jsonl"), {
        sessionId: "session", cwd: root, createId: () => `message-${++id}`,
    });
    return { root, store };
}

test("parent approval answers survive resume and reverse paging", async () => {
    const { root, store } = await fixture();
    try {
        const answers = Array.from({ length: 10 }, (_, i) => ({
            sessionId: "parent", requestId: `request-${i}`, decision: "allow_once" as const,
        }));
        const saved = await store.appendMessage({
            role: "tool_result", toolCallId: "call", toolName: "read",
            content: [{ type: "text", text: "done" }], isError: false,
        }, { parentApprovalAnswers: answers });
        await store.appendMessage({ role: "user", content: [{ type: "text", text: "later" }] });
        const resumed = await SessionStore.open(store.path);
        expect((await resumed.readMessageEntry(saved.id))?.parentApprovalAnswers).toEqual(answers.slice(-8));
        const first = await readSessionReversePage(store.path, undefined, 4096, 1);
        if (first.kind !== "page" || first.next === undefined) throw new Error("Missing cursor");
        const second = await readSessionReversePage(store.path, first.next, 4096, 1);
        if (second.kind !== "page") throw new Error("Unexpected cursor");
        expect(second.records[0]?.record.parentApprovalAnswers).toEqual(answers.slice(-8));
        expect(JSON.stringify(resumed.modelContext())).not.toContain("parentApprovalAnswers");
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("@core pages a real session backwards and keeps cursors valid across appends", async () => {
    const { root, store } = await fixture();
    try {
        const ids: string[] = [];
        for (let i = 0; i < 80; i += 1) {
            ids.push((await store.appendMessage({ role: "user", content: [{ type: "text", text: String(i).padEnd(120, "x") }] })).id);
        }
        const first = await readSessionReversePage(store.path, undefined, 800);
        expect(first.kind).toBe("page");
        if (first.kind !== "page" || first.next === undefined) throw new Error("Missing cursor");
        const seen = first.records.filter(({ record }) => record.type === "message").map(({ record }) => record.id);
        await store.appendMessage({ role: "user", content: [{ type: "text", text: "newer" }] });
        let cursor: ReverseSessionCursor | undefined = first.next;
        let pages = 0;
        while (cursor !== undefined) {
            const page = await readSessionReversePage(store.path, cursor, 800);
            expect(page.kind).toBe("page");
            if (page.kind !== "page") throw new Error("Unexpected invalid cursor");
            seen.push(...page.records.filter(({ record }) => record.type === "message").map(({ record }) => record.id));
            cursor = page.next;
            if (++pages > 100) throw new Error("Cursor did not advance");
        }
        expect(seen).toEqual(ids.reverse());
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("@core skips an oversized record and ignores an unfinished tail", async () => {
    const { root, store } = await fixture();
    try {
        const old = await store.appendMessage({ role: "user", content: [{ type: "text", text: "old" }] });
        await store.appendMessage({ role: "user", content: [{ type: "text", text: "x".repeat(5000) }] });
        await appendFile(store.path, '{"type":"unfinished"');
        let cursor: ReverseSessionCursor | undefined;
        const records: Record<string, unknown>[] = [];
        let oversized = 0;
        let pages = 0;
        do {
            const page = await readSessionReversePage(store.path, cursor, 512);
            if (page.kind !== "page") throw new Error("Unexpected invalid cursor");
            records.push(...page.records.map((item) => item.record));
            oversized += page.oversized.length;
            cursor = page.next;
            if (++pages > 30) throw new Error("Cursor did not advance");
        } while (cursor !== undefined);
        expect(oversized).toBe(1);
        expect(records.some((record) => record.id === old.id)).toBe(true);
        expect(records.some((record) => record.type === "unfinished")).toBe(false);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("@core ignores a tail larger than one page", async () => {
    const { root, store } = await fixture();
    try {
        const message = await store.appendMessage({ role: "user", content: [{ type: "text", text: "complete" }] });
        await appendFile(store.path, `{"partial":"${"x".repeat(3000)}`);
        let cursor: ReverseSessionCursor | undefined;
        let found = false;
        let pages = 0;
        do {
            const page = await readSessionReversePage(store.path, cursor, 512);
            if (page.kind !== "page") throw new Error("Unexpected invalid cursor");
            expect(page.oversized).toHaveLength(0);
            found ||= page.records.some(({ record }) => record.id === message.id);
            cursor = page.next;
            if (++pages > 25) throw new Error("Cursor did not advance");
        } while (cursor !== undefined);
        expect(found).toBe(true);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("@core pages a real session with an oversized header and validates its prefix anchor", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-reverse-header-"));
    try {
        const store = await SessionStore.create(join(root, "session.jsonl"), {
            sessionId: "ordinary-session-id", cwd: "x".repeat(20_000), createId: () => "message-id",
        });
        await store.appendMessage({ role: "user", content: [{ type: "text", text: "x".repeat(3000) }] });
        await appendFile(store.path, `{"partial":"${"x".repeat(3000)}`);
        const first = await readSessionReversePage(store.path, undefined, 512);
        if (first.kind !== "page" || first.next === undefined) throw new Error("Missing cursor");
        expect(first.next.anchor.id).toBe("header:ordinary-session-id");
        await appendFile(store.path, "additional tail");
        let cursor: ReverseSessionCursor | undefined = first.next;
        let oversized = 0;
        let pages = 0;
        while (cursor !== undefined) {
            const page = await readSessionReversePage(store.path, cursor, 512);
            if (page.kind !== "page") throw new Error("Unexpected invalid cursor");
            oversized += page.oversized.length;
            cursor = page.next;
            if (++pages > 100) throw new Error("Cursor did not advance");
        }
        expect(oversized).toBe(2);
        const file = await open(store.path, "r+");
        try {
            const prefix = Buffer.alloc(first.next.anchor.length);
            await file.read(prefix, 0, prefix.length, 0);
            const changed = Buffer.from(prefix.toString().replace("ordinary-session-id", "different-sessionid"));
            expect(changed.length).toBe(prefix.length);
            await file.write(changed, 0, changed.length, 0);
        } finally {
            await file.close();
        }
        expect(await readSessionReversePage(store.path, first.next, 512)).toEqual({ kind: "restart_from_latest" });
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("@core rejects a session ID that does not fit the bounded header prefix", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-reverse-id-"));
    try {
        const store = await SessionStore.create(join(root, "session.jsonl"), {
            sessionId: "x".repeat(20_000), cwd: root,
        });
        await appendFile(store.path, `{"partial":"${"x".repeat(1000)}`);
        await expect(readSessionReversePage(store.path, undefined, 512)).rejects.toThrow("ID does not fit");
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("@core caps records without skipping any at the page boundary", async () => {
    const { root, store } = await fixture();
    try {
        const lines = Array.from({ length: 150 }, (_, id) => JSON.stringify({ type: "event", id: `record-${id}` }));
        await appendFile(store.path, `${lines.join("\n")}\n`);
        const first = await readSessionReversePage(store.path);
        if (first.kind !== "page" || first.next === undefined) throw new Error("Missing cursor");
        expect(first.records).toHaveLength(100);
        const second = await readSessionReversePage(store.path, first.next, 64 * 1024, 10);
        if (second.kind !== "page" || second.next === undefined) throw new Error("Missing cursor");
        expect(second.records).toHaveLength(10);
        const third = await readSessionReversePage(store.path, second.next);
        if (third.kind !== "page") throw new Error("Unexpected invalid cursor");
        const ids = [...first.records, ...second.records, ...third.records].filter(({ record }) => record.type === "event")
            .map(({ record }) => record.id);
        expect(ids).toEqual(Array.from({ length: 150 }, (_, i) => `record-${149 - i}`));
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("@core bounds a page over a long real session", async () => {
    const { root, store } = await fixture();
    try {
        for (let i = 0; i < 100; i += 1) {
            await store.appendMessage({ role: "user", content: [{ type: "text", text: String(i).padEnd(8192, "x") }] });
        }
        const page = await readSessionReversePage(store.path, undefined, 16 * 1024);
        if (page.kind !== "page") throw new Error("Unexpected invalid cursor");
        expect(page.next).toBeDefined();
        expect(page.records.length).toBeLessThanOrEqual(2);
        expect(page.next!.observedSize).toBeGreaterThan(800_000);
        expect(page.next!.before).toBeGreaterThan(700_000);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("@core rejects a cursor after replacement, observed shrinkage or anchor mismatch", async () => {
    for (const change of ["replace", "missing", "shrink", "anchor"] as const) {
        const { root, store } = await fixture();
        try {
            for (let i = 0; i < 8; i += 1) {
                await store.appendMessage({ role: "user", content: [{ type: "text", text: String(i).padEnd(100, "x") }] });
            }
            const page = await readSessionReversePage(store.path, undefined, 500);
            if (page.kind !== "page" || page.next === undefined) throw new Error("Missing cursor");
            const cursor = page.next;
            if (change === "replace") {
                await rename(store.path, `${store.path}.old`);
                await writeFile(store.path, "replacement\n");
            } else if (change === "missing") {
                await rm(store.path);
            } else if (change === "shrink") {
                await truncate(store.path, cursor.observedSize - 1);
            } else {
                const file = await open(store.path, "r+");
                try {
                    const bytes = Buffer.alloc(cursor.anchor.length);
                    await file.read(bytes, 0, bytes.length, cursor.anchor.offset);
                    const value = JSON.parse(bytes.toString("utf8")) as Record<string, unknown>;
                    if (typeof value.id !== "string") throw new Error("Anchor is not a message");
                    const changed = Buffer.from(bytes.toString("utf8").replace(value.id, "z".repeat(value.id.length)));
                    await file.write(changed, 0, changed.length, cursor.anchor.offset);
                } finally {
                    await file.close();
                }
            }
            expect(await readSessionReversePage(store.path, cursor, 500)).toEqual({ kind: "restart_from_latest" });
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    }
});
