import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { NotesStore } from "../../../extensions/notes/store.ts";
import { notesPageFixture } from "./page-fixture";

const browserPath = process.env.NOTES_TEST_BROWSER;

interface RequestBody {
    id: string;
    title: string;
    text: string;
    doc?: string;
    baseRev?: number;
}

async function waitFor(check: () => boolean): Promise<void> {
    const deadline = Date.now() + 5000;
    while (!check()) {
        if (Date.now() > deadline) throw new Error("Timed out waiting for the Notes action");
        await Bun.sleep(10);
    }
}

async function editTitle(page: Page, value: string): Promise<void> {
    const title = page.getByRole("textbox", { name: "Note title" });
    await title.focus();
    await title.fill(value);
    await title.evaluate((input: HTMLInputElement) => input.setSelectionRange(3, 3));
    expect(await title.evaluate(input => document.activeElement === input)).toBe(true);
}

async function checkTitleFocus(page: Page, value: string): Promise<void> {
    await page.waitForFunction(expected => {
        const input = document.querySelector<HTMLInputElement>(".notes-title");
        return input?.value === expected && document.activeElement === input && !input.disabled;
    }, value);
    expect(await page.locator(".notes-title").evaluate((input: HTMLInputElement) => input.selectionStart)).toBe(3);
}

(browserPath ? test : test.skip)("Notes keeps a pending title and its focus through actions", async () => {
    const directory = mkdtempSync(join(tmpdir(), "notes-title-actions-"));
    const store = NotesStore.open(join(directory, "notes.db"));
    const original = store.create({ title: "Crow", text: "A chart.", author: "person" });
    const result = await Bun.build({ entrypoints: ["extensions/notes/browser/main.ts"], target: "browser" });
    if (!result.success || !result.outputs[0]) throw new Error("Notes browser bundle failed");
    const bundle = await result.outputs[0].text();
    const css = await Bun.file("clients/annex/styles.css").text();
    const fixture = (await notesPageFixture()).replace("openPage(){}", "openPage(){return Promise.resolve(true)}");
    let heldRename = false;
    let releaseRename: (() => void) | undefined;
    let defaultEditor: unknown = null;
    let holdDefault = false;
    let defaultPending = false;
    let releaseDefault: (() => void) | undefined;
    let uploadTarget: { doc?: string; baseRev?: number } = {};
    let rejectUpload = false;
    let rejectRename = false;
    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
            const path = new URL(request.url).pathname.split("/").pop();
            if (path === "bundle.js") return new Response(bundle, { headers: { "content-type": "text/javascript" } });
            if (path === "styles.css") return new Response(css, { headers: { "content-type": "text/css" } });
            if (path === "") return new Response(fixture, { headers: { "content-type": "text/html" } });
            const body = request.method === "POST" ? await request.json() as RequestBody : {} as RequestBody;
            if (path === "list") return Response.json(store.list());
            if (path === "read") {
                const note = store.read(body.id)!;
                return Response.json({ title: note.title, text: note.text, rev: note.headRev });
            }
            if (path === "create") {
                const note = store.create({ title: body.title, text: body.text, author: "person" });
                return Response.json({ id: note.id });
            }
            if (path === "rename") {
                heldRename = true;
                await new Promise<void>(resolve => { releaseRename = resolve; });
                heldRename = false;
                if (rejectRename) return Response.json({ error: "Rename refused" }, { status: 500 });
                store.rename(body.id, body.title);
                return Response.json({});
            }
            if (path === "upload-start") {
                if (rejectUpload) return Response.json({ error: "Upload refused" }, { status: 500 });
                uploadTarget = { doc: body.doc, baseRev: body.baseRev };
                return Response.json({ uploadId: "upload" });
            }
            if (path === "upload-finish") {
                if (uploadTarget.doc === undefined) {
                    const note = store.create({ title: "Uploaded crow", text: body.text, author: "person" });
                    return Response.json({ note: { id: note.id } });
                }
                const saved = store.save({ id: uploadTarget.doc, baseRev: uploadTarget.baseRev!, text: body.text, author: "person" });
                return Response.json({ note: { id: uploadTarget.doc }, result: saved });
            }
            if (path === "editor-default") {
                if (request.method === "POST") {
                    if (holdDefault) {
                        defaultPending = true;
                        await new Promise<void>(resolve => { releaseDefault = resolve; });
                        defaultPending = false;
                    }
                    defaultEditor = body;
                }
                return Response.json({ editor: defaultEditor });
            }
            const responses: Record<string, unknown> = {
                conflicts: { conflicts: [], next_before: null },
                backlinks: { backlinks: [], next_cursor: null },
                head: { rev: 1, title: typeof body.id === "string" ? store.read(body.id)?.title ?? "Untitled note" : "Untitled note", image_version: 0, conflict_version: "0" },
                editors: { pages: [{ extensionId: "crow.editor", pageId: "edit", title: "Source" }], nextOffset: null },
            };
            return path && path in responses ? Response.json(responses[path]) : Response.json({ error: path }, { status: 404 });
        },
    });
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    try {
        browser = await chromium.launch({ executablePath: browserPath, headless: true });
        const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
        page.setDefaultTimeout(5000);
        await page.goto(`http://127.0.0.1:${server.port}/`);
        await page.getByRole("button", { name: /Crow/ }).click();
        await page.getByRole("button", { name: "Open with" }).waitFor({ state: "visible" });
        await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>(".notes-editor-picker > button")?.disabled);

        await editTitle(page, "Harbor editor");
        await page.getByRole("button", { name: "Open with" }).click();
        await waitFor(() => heldRename);
        await page.getByRole("menuitemradio", { name: "Source" }).click();
        releaseRename?.();
        await checkTitleFocus(page, "Harbor editor");
        expect(store.read(original.id)?.title).toBe("Harbor editor");

        await editTitle(page, "Harbor default");
        await page.getByRole("button", { name: "Open with" }).click();
        await waitFor(() => heldRename);
        await page.getByRole("menuitem", { name: "Make this the default" }).click();
        releaseRename?.();
        await checkTitleFocus(page, "Harbor default");
        await waitFor(() => store.read(original.id)?.title === "Harbor default");
        expect(defaultEditor).toEqual({ extensionId: "crow.editor", pageId: "edit" });

        await editTitle(page, "Harbor upload");
        await page.getByRole("button", { name: "More", exact: true }).click();
        await waitFor(() => heldRename);
        const localChooser = page.waitForEvent("filechooser");
        await page.getByRole("menuitem", { name: "Upload files into this note" }).click();
        await (await localChooser).setFiles({ name: "crow.md", mimeType: "text/markdown", buffer: Buffer.from("New chart.") });
        releaseRename?.();
        await checkTitleFocus(page, "Harbor upload");
        await waitFor(() => store.read(original.id)?.text === "New chart.");
        expect(store.read(original.id)?.title).toBe("Harbor upload");

        rejectUpload = true;
        await editTitle(page, "Harbor retry");
        await page.getByRole("button", { name: "Upload", exact: true }).click();
        await waitFor(() => heldRename);
        const pageChooser = page.waitForEvent("filechooser");
        await page.getByRole("menuitem", { name: "Files", exact: true }).click();
        await (await pageChooser).setFiles({ name: "crow.md", mimeType: "text/markdown", buffer: Buffer.from("Chart.") });
        releaseRename?.();
        await page.getByText(/Upload refused/).waitFor();
        await checkTitleFocus(page, "Harbor retry");
        await editTitle(page, "Harbor cancel");
        await page.getByRole("button", { name: "More", exact: true }).click();
        await waitFor(() => heldRename);
        const cancelledChooser = page.waitForEvent("filechooser");
        await page.getByRole("menuitem", { name: "Upload files into this note" }).click();
        await cancelledChooser;
        await page.locator('.notes-editor-actions input[type="file"]').first().dispatchEvent("cancel");
        releaseRename?.();
        await checkTitleFocus(page, "Harbor cancel");
        await waitFor(() => store.read(original.id)?.title === "Harbor cancel");

        holdDefault = true;
        await editTitle(page, "Harbor focus elsewhere");
        await page.getByRole("button", { name: "Open with" }).click();
        await waitFor(() => heldRename);
        await page.getByRole("menuitem", { name: "Make this the default" }).click();
        await waitFor(() => defaultPending);
        releaseRename?.();
        await waitFor(() => store.read(original.id)?.title === "Harbor focus elsewhere");
        const search = page.getByRole("searchbox", { name: "Search notes" });
        await search.click();
        releaseDefault?.();
        await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>(".notes-editor-picker > button")?.disabled);
        expect(await search.evaluate(input => document.activeElement === input)).toBe(true);
        holdDefault = false;

        rejectRename = true;
        await editTitle(page, "Harbor unsaved");
        await page.getByRole("button", { name: "New note" }).click();
        await waitFor(() => heldRename);
        releaseRename?.();
        await page.getByText(/Could not rename/).waitFor();
        await checkTitleFocus(page, "Harbor unsaved");
        expect(store.read(original.id)?.title).toBe("Harbor focus elsewhere");
        rejectRename = false;

        await editTitle(page, "Harbor before new note");
        await page.getByRole("button", { name: "New note" }).click();
        await waitFor(() => heldRename);
        expect(store.read(original.id)?.title).toBe("Harbor focus elsewhere");
        releaseRename?.();
        await page.waitForFunction(() => {
            const title = document.querySelector<HTMLInputElement>(".notes-title");
            return title?.value === "Untitled note" && document.activeElement === title;
        });
        expect(store.read(original.id)?.title).toBe("Harbor before new note");
        const created = store.list().notes.find(note => note.id !== original.id)!;

        rejectUpload = false;
        await editTitle(page, "Fresh deck");
        await page.getByRole("button", { name: "Upload", exact: true }).click();
        await waitFor(() => heldRename);
        const newChooser = page.waitForEvent("filechooser");
        await page.getByRole("menuitem", { name: "Files", exact: true }).click();
        await (await newChooser).setFiles({ name: "crow.md", mimeType: "text/markdown", buffer: Buffer.from("Uploaded chart.") });
        releaseRename?.();
        await page.waitForFunction(() => document.querySelector<HTMLInputElement>(".notes-title")?.value === "Uploaded crow");
        expect(store.read(created.id)?.title).toBe("Fresh deck");
        expect(store.list().notes.some(note => note.title === "Uploaded crow")).toBe(true);
    } finally {
        releaseRename?.();
        releaseDefault?.();
        try { await browser?.close(); } finally {
            server.stop(true);
            store.close();
            rmSync(directory, { recursive: true, force: true });
        }
    }
}, 60_000);
