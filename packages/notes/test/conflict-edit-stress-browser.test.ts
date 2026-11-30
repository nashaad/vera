import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { NotesStore } from "../../../extensions/notes/store.ts";
import type { NoteConflictUpdate } from "../../../extensions/notes/types.ts";
import { notesPageFixture } from "./page-fixture";

const browserPath = process.env.NOTES_TEST_BROWSER;
const seed = 0x17c0ffee;
const editCount = 2000;

interface RequestBody {
    id: string;
    state: "open" | "resolved";
    rev: number;
    from: number;
    base_rev: number;
    text: string;
    conflict_updates?: { id: number; mine: string; fold_ids?: number[]; defer_mine?: boolean }[];
}

async function text(page: Page): Promise<string> {
    return (await page.locator(".cm-line").allTextContents()).join("\n");
}

(browserPath ? test : test.skip)("seeded conflict editing persists 2000 keyboard edits", async () => {
    const started = Date.now();
    const directory = mkdtempSync(join(tmpdir(), "notes-conflict-stress-"));
    const path = join(directory, "notes.db");
    const store = NotesStore.open(path);
    const lines = ["Above crow", "", "Conflict crow", "", "Below crow"];
    const original = store.create({ title: "Crow stress", text: lines.join("\n"), author: "person" });
    const db = new Database(path);
    db.query(`INSERT INTO conflicts (doc, rev, at, kept, base, mine, suggested, author, state, created_at)
        VALUES (?, 1, 2, 'Conflict crow', 'Old crow', 'Preserved draft crow', NULL, 'person', 'open', 1)`).run(original.id);
    db.close();
    const build = await Bun.build({ entrypoints: ["extensions/notes/browser/main.ts"], target: "browser" });
    if (!build.success || !build.outputs[0]) throw new Error("Notes browser bundle failed");
    const bundle = await build.outputs[0].text();
    const css = await Bun.file("clients/annex/styles.css").text();
    const fixture = await notesPageFixture();
    let saves = 0;
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
        const endpoint = new URL(request.url).pathname.split("/").pop();
        if (endpoint === "bundle.js") return new Response(bundle, { headers: { "content-type": "text/javascript" } });
        if (endpoint === "styles.css") return new Response(css, { headers: { "content-type": "text/css" } });
        if (endpoint === "") return new Response(fixture, { headers: { "content-type": "text/html" } });
        const body = request.method === "POST" ? await request.json() as RequestBody : {} as RequestBody;
        if (endpoint === "list") return Response.json(store.list());
        if (endpoint === "read") {
            const note = store.read(body.id)!;
            return Response.json({ title: note.title, text: note.text, rev: note.headRev });
        }
        if (endpoint === "save") {
            const updates: NoteConflictUpdate[] | undefined = body.conflict_updates?.map(row => ({ id: row.id, mine: row.mine, foldIds: row.fold_ids, deferMine: row.defer_mine }));
            const result = store.save({ id: body.id, baseRev: body.base_rev, text: body.text, author: "person", conflictUpdates: updates });
            saves++;
            return Response.json(result);
        }
        if (endpoint === "head") return Response.json(store.headState(body.id));
        if (endpoint === "changes") return Response.json(store.changes(body.id, body.from));
        if (endpoint === "revision") return Response.json({ text: store.revision(body.id, body.rev) });
        if (endpoint === "conflicts") {
            const result = store.conflicts(body.id, { state: body.state });
            return Response.json({ conflicts: result.conflicts, next_before: result.nextBefore });
        }
        const responses: Record<string, unknown> = {
            backlinks: { backlinks: [], next_cursor: null },
            "broken-links": { links: [], next_cursor: null },
            editors: { pages: [], nextOffset: null },
            "editor-default": { editor: null },
        };
        return endpoint && endpoint in responses ? Response.json(responses[endpoint]) : Response.json({ error: endpoint }, { status: 404 });
    } });
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    let checks = 0;
    let random = seed;
    const next = () => {
        random ^= random << 13;
        random ^= random >>> 17;
        random ^= random << 5;
        return random >>> 0;
    };
    try {
        browser = await chromium.launch({ executablePath: browserPath, headless: true });
        let page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
        page.setDefaultTimeout(5000);
        const open = async () => {
            await page.goto(`http://127.0.0.1:${server.port}/`);
            await page.getByRole("button", { name: "Crow stress" }).click();
            await page.locator(".notes-conflict-box").waitFor();
        };
        await open();
        expect(await text(page)).toBe(lines.join("\n"));
        for (let i = 0; i < editCount; i++) {
            const line = [0, 2, 4][next() % 3]!;
            const target = page.locator(".cm-line").nth(line);
            await target.click();
            await target.evaluate(element => {
                const range = document.createRange();
                range.selectNodeContents(element);
                range.collapse(false);
                const selection = window.getSelection()!;
                selection.removeAllRanges();
                selection.addRange(range);
            });
            if ((next() % 3 === 0) && lines[line]!.length > 12) {
                await page.keyboard.press("Backspace");
                lines[line] = lines[line]!.slice(0, -1);
            } else {
                const char = String.fromCharCode(97 + next() % 26);
                await page.keyboard.type(char);
                lines[line] += char;
            }
            if ((i + 1) % 100 === 0) {
                expect(await text(page)).toBe(lines.join("\n"));
                expect(await page.getByText(/Saving and live updates paused/).count()).toBe(0);
                checks++;
            }
            if ((i + 1) % 200 === 0) await page.waitForTimeout(800);
        }
        const expected = lines.join("\n");
        const deadline = Date.now() + 10000;
        while (store.read(original.id)?.text !== expected) {
            if (Date.now() > deadline) throw new Error("Autosave did not reach the expected text");
            await Bun.sleep(25);
        }
        expect(saves).toBeGreaterThan(1);
        expect(store.conflicts(original.id, { state: "open" }).conflicts[0]?.mine).toBe("Preserved draft crow");
        await page.close();
        page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
        page.setDefaultTimeout(5000);
        await open();
        expect(await text(page)).toBe(expected);
        expect(await page.locator(".notes-conflict-box").textContent()).toContain("Preserved draft crow");
        expect(await page.getByText(/Saving and live updates paused/).count()).toBe(0);
        store.close();
        const reopened = NotesStore.open(path);
        try {
            expect(reopened.read(original.id)?.text).toBe(expected);
            expect(reopened.conflicts(original.id, { state: "open" }).conflicts[0]?.mine).toBe("Preserved draft crow");
        } finally { reopened.close(); }
        console.log(`seed=${seed} edits=${editCount} checks=${checks} expected_chars=${expected.length} saved_chars=${expected.length} saves=${saves} elapsed_ms=${Date.now() - started}`);
    } finally {
        await browser?.close();
        server.stop(true);
        try { store.close(); } catch {}
        rmSync(directory, { recursive: true, force: true });
    }
}, 180_000);
