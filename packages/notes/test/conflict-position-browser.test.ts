import { expect, test } from "bun:test";
import { chromium, type Page } from "playwright-core";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConflictChangedError, NotesStore } from "../../../extensions/notes/store.ts";
import type { NoteConflictUpdate } from "../../../extensions/notes/types.ts";
import { notesPageFixture } from "./page-fixture";

const browserPath = process.env.NOTES_TEST_BROWSER;
const initial = "Above crow\n\nConflict crow\n\nBelow first\nBelow second\nBelow third";

async function text(page: Page): Promise<string> {
    return page.locator(".cm-line").allTextContents().then(lines => lines.join("\n"));
}

async function cursor(page: Page): Promise<{ line: string; offset: number }> {
    return page.evaluate(() => {
        const selection = window.getSelection()!;
        const node = selection.anchorNode!;
        const line = node.parentElement!.closest(".cm-line")!;
        const range = document.createRange();
        range.selectNodeContents(line);
        range.setEnd(node, selection.anchorOffset);
        return { line: line.textContent!, offset: range.toString().length };
    });
}

(browserPath ? test : test.skip)("@core conflict box editing and hit testing preserve lines", async () => {
    const build = await Bun.build({ entrypoints: ["extensions/notes/browser/main.ts"], target: "browser" });
    if (!build.success || !build.outputs[0]) throw new Error("Notes browser bundle failed");
    const bundle = await build.outputs[0].text();
    const css = await Bun.file("clients/annex/styles.css").text();
    const fixture = await notesPageFixture();
    const directory = mkdtempSync(join(tmpdir(), "notes-conflict-position-"));
    const path = join(directory, "notes.db");
    const store = NotesStore.open(path);
    const note = store.create({ title: "Voyage notes", text: initial, author: "person" });
    const db = new Database(path);
    db.query(`INSERT INTO conflicts (doc, rev, at, kept, base, mine, suggested, author, state, created_at)
        VALUES (?, 1, 2, 'Conflict crow', 'Old crow', 'Draft crow', NULL, 'person', 'open', 1)`).run(note.id);
    db.close();
    let saves = 0;
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
        const path = new URL(request.url).pathname.split("/").pop();
        if (path === "bundle.js") return new Response(bundle, { headers: { "content-type": "text/javascript" } });
        if (path === "styles.css") return new Response(css, { headers: { "content-type": "text/css" } });
        if (path === "") return new Response(fixture, { headers: { "content-type": "text/html" } });
        const body = request.method === "POST" ? await request.json() as Record<string, unknown> : {};
        if (path === "save") {
            const updates = (body.conflict_updates as { id: number; mine: string; fold_ids?: number[]; defer_mine?: boolean }[] | undefined)
                ?.map(row => ({ id: row.id, mine: row.mine, foldIds: row.fold_ids, deferMine: row.defer_mine } satisfies NoteConflictUpdate));
            const result = store.save({ id: String(body.id), baseRev: Number(body.base_rev), text: String(body.text), author: "person", conflictUpdates: updates });
            saves++;
            return Response.json(result);
        }
        const current = store.read(note.id)!;
        const conflicts = store.conflicts(note.id, { state: "open" });
        const data: Record<string, unknown> = {
            list: store.list(),
            read: { rev: current.headRev, title: current.title, text: current.text },
            conflicts: { conflicts: conflicts.conflicts, next_before: conflicts.nextBefore },
            backlinks: { backlinks: [], next_cursor: null }, "broken-links": { links: [], next_cursor: null },
            head: store.headState(note.id), editors: { pages: [], nextOffset: null }, "editor-default": { editor: null },
        };
        return path && path in data ? Response.json(data[path]) : Response.json({ error: path }, { status: 404 });
    } });
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    try {
        browser = await chromium.launch({ executablePath: browserPath, headless: true });
        const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
        page.setDefaultTimeout(5000);
        await page.goto(`http://127.0.0.1:${server.port}/`);
        await page.getByRole("button", { name: "Voyage notes" }).click();
        await page.locator(".notes-conflict-box").waitFor();
        await page.waitForFunction(() => document.querySelector(".notes-status")?.textContent === "Saved. 1 conflict open.");
        const box = page.locator(".notes-conflict-box");
        const actions = box.locator(".notes-conflict-actions").first();
        await actions.getByRole("button", { name: "Edit" }).click();
        const field = box.locator("textarea");
        expect(await actions.evaluate(element => ({ hidden: element.hasAttribute("hidden"), display: getComputedStyle(element).display }))).toEqual({ hidden: true, display: "none" });
        expect(await field.evaluate(element => ({ focused: document.activeElement === element, focusVisible: element.matches(":focus-visible"), outline: getComputedStyle(element).outlineStyle }))).toEqual({ focused: true, focusVisible: true, outline: "solid" });
        await actions.locator("button").filter({ hasText: "Edit" }).evaluate(element => element.dispatchEvent(new MouseEvent("click", { bubbles: true })));
        expect(await field.count()).toBe(1);
        await page.keyboard.press("Tab");
        expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Apply");
        await field.fill("Unfinished crow");
        expect(await page.locator(".notes-status").textContent()).toBe("Unsaved");
        await box.getByRole("button", { name: "Cancel" }).click();
        expect(await field.count()).toBe(0);
        expect(await actions.isVisible()).toBe(true);
        expect(await page.locator(".notes-status").textContent()).toBe("Saved. 1 conflict open.");
        expect(await text(page)).toBe(initial);
        for (const target of ["Below first", "Below third"]) {
            const line = page.locator(".cm-line").filter({ hasText: target });
            const box = await line.boundingBox();
            if (!box) throw new Error(`Missing line ${target}`);
            await page.mouse.click(box.x + 12, box.y + box.height / 2);
            expect((await cursor(page)).line).toBe(target);
            await page.keyboard.press("Home");
            expect(await cursor(page)).toEqual({ line: target, offset: 0 });
            await page.keyboard.press("End");
            expect(await cursor(page)).toEqual({ line: target, offset: target.length });
        }
        await page.locator(".cm-line").filter({ hasText: "Below second" }).click();
        await page.keyboard.press("Home");
        await page.keyboard.press("ArrowUp");
        expect((await cursor(page)).line).toBe("Below first");
        await page.keyboard.press("ArrowDown");
        expect((await cursor(page)).line).toBe("Below second");
        let expected = initial;
        for (const pause of [false, true]) {
            for (const target of ["Above crow", "Conflict crow", "Below first"]) {
                const line = page.locator(".cm-line").filter({ hasText: target }).first();
                await line.click();
                await page.keyboard.press("Home");
                await page.keyboard.press("ArrowRight");
                await page.keyboard.press("ArrowLeft");
                await page.keyboard.press("End");
                await page.keyboard.press("ArrowLeft");
                await page.keyboard.press("ArrowRight");
                const savesBeforeTyping = saves;
                await page.keyboard.type("x");
                expected = expected.replace(target, `${target}x`);
                expect(await text(page)).toBe(expected);
                if (pause) {
                    const deadline = Date.now() + 5000;
                    while (saves <= savesBeforeTyping || store.read(note.id)?.text !== expected) {
                        if (Date.now() > deadline) throw new Error(`Autosave did not complete: ${JSON.stringify({ saves, savesBeforeTyping, expected })}`);
                        await Bun.sleep(20);
                    }
                    expect(store.read(note.id)?.text).toBe(expected);
                    expect(store.conflicts(note.id, { state: "open" }).conflicts[0]?.mine).toBe("Draft crow");
                }
                const savesBeforeEnter = saves;
                await page.keyboard.press("Enter");
                expected = expected.replace(`${target}x`, `${target}x\n`);
                expect(await text(page)).toBe(expected);
                if (pause) {
                    const deadline = Date.now() + 5000;
                    while (saves <= savesBeforeEnter || store.read(note.id)?.text !== expected) {
                        if (Date.now() > deadline) throw new Error(`Split autosave did not complete: ${JSON.stringify({ saves, savesBeforeEnter, expected })}`);
                        await Bun.sleep(20);
                    }
                    const row = store.conflicts(note.id, { state: "open" }).conflicts[0]!;
                    expect(row.mine).toBe("Draft crow");
                    if (target === "Conflict crow") {
                        expect(() => store.resolve({ conflict: row.id, choice: "mine", author: "person" })).toThrow(ConflictChangedError);
                        expect(store.read(note.id)?.text).toBe(expected);
                        expect(store.conflicts(note.id, { state: "open" }).conflicts[0]?.mine).toBe("Draft crow");
                    }
                }
                await page.keyboard.press("Backspace");
                expected = expected.replace(`${target}x\n`, `${target}x`);
                expect(await text(page)).toBe(expected);
                await page.keyboard.press("Backspace");
                expected = expected.replace(`${target}x`, target);
                expect(await text(page)).toBe(expected);
                expect({ target, pause, paused: await page.getByText(/Saving and live updates paused/).count() }).toEqual({ target, pause, paused: 0 });
            }
        }
        await page.locator(".cm-line").filter({ hasText: "Below third" }).click();
        await page.keyboard.press("End");
        await page.keyboard.type(" saved");
        expected += " saved";
        expect(await text(page)).toBe(expected);
        const deadline = Date.now() + 5000;
        while (store.read(note.id)?.text !== expected) {
            if (Date.now() > deadline) throw new Error(`Save did not complete: ${JSON.stringify({ expected, saves })}`);
            await Bun.sleep(20);
        }
        expect(store.read(note.id)?.text).toBe(expected);
        expect(store.conflicts(note.id, { state: "open" }).conflicts[0]?.mine).toBe("Draft crow");
        expect(await page.getByText(/Saving and live updates paused/).count()).toBe(0);
        const conflictLine = page.locator(".cm-line").filter({ hasText: "Conflict crow" }).first();
        await conflictLine.click();
        await page.keyboard.press("End");
        await page.keyboard.press("Delete");
        const crossed = expected.replace("Conflict crow\n", "Conflict crow");
        expect(await text(page)).toBe(crossed);
        expect(await page.getByText(/Saving and live updates paused/).count()).toBe(0);
        const joinDeadline = Date.now() + 5000;
        while (store.read(note.id)?.text !== crossed) {
            if (Date.now() > joinDeadline) throw new Error("Joined paragraph did not save");
            await Bun.sleep(20);
        }
        expect(store.read(note.id)?.text).toBe(crossed);
        expect(store.conflicts(note.id, { state: "open" }).conflicts[0]?.mine).toBe("Draft crow");
    } finally {
        await browser?.close();
        server.stop(true);
        store.close();
        rmSync(directory, { recursive: true, force: true });
    }
}, 60000);
