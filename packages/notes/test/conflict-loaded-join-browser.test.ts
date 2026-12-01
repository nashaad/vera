import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { Database } from "bun:sqlite";
import { NotesStore } from "../../../extensions/notes/store.ts";
import type { LeavingSave } from "../../../extensions/notes/browser/api.ts";
import type { NoteSaveEditor } from "../../../extensions/notes/types.ts";
import { notesPageFixture } from "./page-fixture.ts";

interface ConflictUpdate {
    id: number;
    mine: string;
    fold_ids?: number[];
    defer_mine?: boolean;
}

interface NotesRequest {
    id: string;
    from: number;
    rev: number;
    state: "open" | "resolved";
    before?: number;
    limit?: number;
    base_rev: number;
    text?: string;
    editor: NoteSaveEditor;
    base: LeavingSave["base"];
    change: LeavingSave["change"];
    in_flight?: LeavingSave["inFlight"];
    conflict_updates?: ConflictUpdate[];
}

const executablePath = process.env.NOTES_TEST_BROWSER;
const browserDescribe = executablePath ? describe : describe.skip;

browserDescribe("@core loaded conflict joins in a browser", () => {
    let browser: Browser;
    beforeAll(async () => { browser = await chromium.launch({ executablePath, headless: true }); });
    afterAll(async () => { await browser.close(); });

    test("Backspace, Delete, replacement, cut and undo preserve separately saved drafts", async () => {
        const directory = mkdtempSync(join(tmpdir(), "notes-loaded-join-"));
        const path = join(directory, "notes.db");
        const store = NotesStore.open(path);
        const db = new Database(path);
        const initial = "Alpha kept\n\nBeta kept\n";
        const cases = ["Backspace", "Delete", "Replace", "Cut"] as const;
        const notes = cases.map(title => {
            const note = store.create({ title, text: initial, author: "person" });
            const insert = db.query(`INSERT INTO conflicts (doc, base, mine, kept, suggested, rev, at, author, state, created_at)
                VALUES (?, ?, ?, ?, NULL, ?, ?, 'person', 'open', ?)`);
            insert.run(note.id, "Alpha base", "Alpha draft", "Alpha kept", note.headRev, 0, 1);
            insert.run(note.id, "Beta base", "Beta draft", "Beta kept", note.headRev, 2, 2);
            return note;
        });
        db.close();
        const fixture = await notesPageFixture();
        const css = await Bun.file("clients/annex/styles.css").text();
        const bundle = await Bun.build({ entrypoints: [join(import.meta.dir, "../../../extensions/notes/browser/main.ts")], target: "browser" });
        if (!bundle.success || !bundle.outputs[0]) throw new Error("Notes bundle failed");
        const script = await bundle.outputs[0].text();
        const server = Bun.serve({
            hostname: "127.0.0.1", port: 0,
            fetch: async request => {
                const url = new URL(request.url);
                if (url.pathname === "/") return new Response(fixture, { headers: { "content-type": "text/html" } });
                if (url.pathname === "/styles.css") return new Response(css, { headers: { "content-type": "text/css" } });
                if (url.pathname === "/bundle.js") return new Response(script, { headers: { "content-type": "application/javascript" } });
                if (url.pathname === "/api/editors") return Response.json({ pages: [], nextOffset: null });
                if (url.pathname === "/api/editor-default") return Response.json({ editor: null });
                if (!url.pathname.startsWith("/api/")) return new Response("not found", { status: 404 });
                const body = request.method === "POST" ? await request.json() as NotesRequest : {} as NotesRequest;
                const id = body.id as string;
                let result: unknown;
                switch (url.pathname) {
                    case "/api/list": {
                        const listing = store.list();
                        result = { notes: listing.notes, next_cursor: listing.nextCursor };
                        break;
                    }
                    case "/api/read": {
                        const note = store.read(id)!;
                        result = { rev: note.headRev, title: note.title, text: note.text };
                        break;
                    }
                    case "/api/head": result = store.headState(id); break;
                    case "/api/changes": result = store.changes(id, body.from); break;
                    case "/api/revision": result = { text: store.revision(id, body.rev) }; break;
                    case "/api/conflicts": {
                        const conflicts = store.conflicts(id, { state: body.state, before: body.before, limit: body.limit });
                        result = { conflicts: conflicts.conflicts, next_before: conflicts.nextBefore };
                        break;
                    }
                    case "/api/backlinks": result = { backlinks: [], next_cursor: null }; break;
                    case "/api/save":
                        result = store.save({
                            id, baseRev: body.base_rev, author: "person", editor: body.editor,
                            ...(body.text === undefined ? { base: body.base, change: body.change, inFlight: body.in_flight } : { text: body.text }),
                            conflictUpdates: body.conflict_updates?.map(item => ({ id: item.id, mine: item.mine, foldIds: item.fold_ids, deferMine: item.defer_mine })),
                        });
                        break;
                    default: return new Response("not found", { status: 404 });
                }
                return Response.json(result);
            },
        });
        const context = await browser.newContext();
        const page = await context.newPage();
        const modifier = process.platform === "darwin" ? "Meta" : "Control";
        const selectBoth = async (current: Page) => {
            await current.locator(".cm-line").filter({ hasText: "Alpha kept" }).click();
            await current.keyboard.press("Home");
            await current.keyboard.down("Shift");
            await current.keyboard.press("ArrowDown");
            await current.keyboard.press("ArrowDown");
            await current.keyboard.press("End");
            await current.keyboard.up("Shift");
        };
        const check = async (id: string, expected: string) => {
            const deadline = Date.now() + 5000;
            while (store.read(id)!.text !== expected && Date.now() < deadline) await Bun.sleep(20);
            expect(store.read(id)!.text).toBe(expected);
            expect(store.conflicts(id, { state: "open" }).conflicts.map(row => row.mine).sort()).toEqual(["Alpha draft", "Beta draft"]);
            expect(await page.locator(".notes-conflict-box").count()).toBe(2);
            expect(await page.locator(".notes-status").textContent()).not.toContain("paused");
        };
        try {
            await page.goto(`http://127.0.0.1:${server.port}/`);
            for (const [index, title] of cases.entries()) {
                await page.getByRole("button", { name: title, exact: false }).first().click();
                await page.locator(".notes-conflict-box").first().waitFor();
                if (title === "Backspace") {
                    await page.locator(".cm-line").filter({ hasText: "Beta kept" }).click();
                    await page.keyboard.press("Home");
                    await page.keyboard.press("Backspace");
                    await check(notes[index]!.id, "Alpha kept\nBeta kept\n");
                } else if (title === "Delete") {
                    await page.locator(".cm-line").filter({ hasText: "Alpha kept" }).click();
                    await page.keyboard.press("End");
                    await page.keyboard.press("Delete");
                    await check(notes[index]!.id, "Alpha kept\nBeta kept\n");
                } else if (title === "Replace") {
                    await selectBoth(page);
                    await page.keyboard.type("joined words");
                    await check(notes[index]!.id, "joined words\n");
                } else {
                    await selectBoth(page);
                    const cut = await page.locator(".cm-content").evaluate(element => {
                        const clipboard = new DataTransfer();
                        const event = new ClipboardEvent("cut", { bubbles: true, cancelable: true, clipboardData: clipboard });
                        element.dispatchEvent(event);
                        return { text: clipboard.getData("text/plain"), prevented: event.defaultPrevented };
                    });
                    expect(cut).toEqual({ text: "Alpha kept\n\nBeta kept", prevented: true });
                    await check(notes[index]!.id, "\n");
                    await page.keyboard.press(`${modifier}+z`);
                    await check(notes[index]!.id, initial);
                }
            }
        } finally {
            await context.close();
            server.stop(true);
            store.close();
            rmSync(directory, { recursive: true, force: true });
        }
    }, 30000);
});
