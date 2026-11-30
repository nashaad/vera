import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { NotesStore } from "../../../extensions/notes/store.ts";
import type { NoteSaveEditor } from "../../../extensions/notes/types.ts";
import { notesPageFixture } from "./page-fixture.ts";

interface RequestBody {
    id: string;
    from: number;
    base_rev: number;
    text: string;
    editor: NoteSaveEditor;
    doc: string;
    baseRev: number;
}

const executablePath = process.env.NOTES_TEST_BROWSER;

(executablePath ? test : test.skip)("Notes keeps image requests stable across edits, scrolling and live changes", async () => {
    const directory = mkdtempSync(join(tmpdir(), "notes-image-requests-"));
    const store = NotesStore.open(join(directory, "notes.db"));
    const fixture = await notesPageFixture();
    const css = await Bun.file("clients/annex/styles.css").text();
    const build = await Bun.build({ entrypoints: ["extensions/notes/browser/main.ts"], target: "browser" });
    if (!build.success || !build.outputs[0]) throw new Error("Notes bundle failed");
    const script = await build.outputs[0].text();
    const requests = new Map<string, number>();
    let imageVersion = 7;
    let missingAvailable = false;
    let uploadTarget: { id: string; baseRev: number } | undefined;
    const count = (key: string) => requests.set(key, (requests.get(key) ?? 0) + 1);
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"></svg>';
    const server = Bun.serve({
        hostname: "127.0.0.1", port: 0,
        fetch: async request => {
            const url = new URL(request.url);
            if (url.pathname === "/") return new Response(fixture, { headers: { "content-type": "text/html" } });
            if (url.pathname === "/styles.css") return new Response(css, { headers: { "content-type": "text/css" } });
            if (url.pathname === "/bundle.js") return new Response(script, { headers: { "content-type": "application/javascript" } });
            if (url.pathname === "/remote.svg") {
                count("remote");
                return new Response("missing", { status: 404, headers: { "cache-control": "no-store" } });
            }
            if (url.pathname === "/api/image") {
                const path = url.searchParams.get("path") ?? "";
                count(path);
                const ok = path === "./local.svg" || path === "./wiki.svg" || (path === "./missing.svg" && missingAvailable);
                return new Response(ok ? svg : "missing", { status: ok ? 200 : 404, headers: { "content-type": ok ? "image/svg+xml" : "text/plain", "cache-control": "no-store" } });
            }
            if (url.pathname === "/api/upload-image") {
                await request.arrayBuffer();
                return Response.json({});
            }
            if (url.pathname === "/api/editors") return Response.json({ pages: [], nextOffset: null });
            if (url.pathname === "/api/editor-default") return Response.json({ editor: null });
            if (!url.pathname.startsWith("/api/")) return new Response("not found", { status: 404 });
            const body = request.method === "POST" ? await request.json() as RequestBody : {} as RequestBody;
            switch (url.pathname) {
                case "/api/list": {
                    const list = store.list();
                    return Response.json({ notes: list.notes, next_cursor: list.nextCursor });
                }
                case "/api/read": {
                    const read = store.read(body.id)!;
                    return Response.json({ rev: read.headRev, title: read.title, text: read.text });
                }
                case "/api/head": return Response.json({ ...store.headState(body.id), image_version: imageVersion });
                case "/api/changes": return Response.json(store.changes(body.id, body.from));
                case "/api/conflicts": return Response.json({ conflicts: [], next_before: null });
                case "/api/backlinks": return Response.json({ backlinks: [], next_cursor: null });
                case "/api/save": return Response.json(store.save({ id: body.id, baseRev: body.base_rev, text: body.text, editor: body.editor, author: "person" }));
                case "/api/upload-start":
                    uploadTarget = { id: body.doc, baseRev: body.baseRev };
                    return Response.json({ uploadId: "image-test" });
                case "/api/upload-finish": {
                    if (!uploadTarget) throw new Error("Missing upload target");
                    const result = store.save({ id: uploadTarget.id, baseRev: uploadTarget.baseRev, text: body.text, author: "person" });
                    missingAvailable = true;
                    imageVersion++;
                    return Response.json({ result, warnings: [] });
                }
                default: return new Response("not found", { status: 404 });
            }
        },
    });
    const remote = `http://127.0.0.1:${server.port}/remote.svg`;
    const text = [
        "Type here", "", "![Local map|80](./local.svg)", "", "![Missing map](./missing.svg)", "",
        `![Remote map](${remote})`, "", "![[./wiki.svg|80]]", "", "![[./wiki-missing.svg]]", "",
        "> [!NOTE]", "> ![Callout map](./callout-missing.svg)", "",
        ...Array.from({ length: 120 }, (_, index) => `Paragraph ${index}.`), "", "Bottom of note",
    ].join("\n");
    const note = store.create({ title: "Image requests", text, author: "person" });
    const browser = await chromium.launch({ executablePath, headless: true });
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const keys = ["./local.svg", "./missing.svg", "remote", "./wiki.svg", "./wiki-missing.svg", "./callout-missing.svg"];
    const counts = () => Object.fromEntries(keys.map(key => [key, requests.get(key) ?? 0]));
    const waitFor = async (check: () => boolean) => {
        const deadline = Date.now() + 5000;
        while (!check() && Date.now() < deadline) await Bun.sleep(20);
        expect(check()).toBe(true);
    };
    try {
        await page.goto(`http://127.0.0.1:${server.port}/`);
        await page.getByRole("button", { name: "Image requests", exact: false }).click();
        await waitFor(() => keys.every(key => requests.get(key) === 1));
        await page.getByText("Missing image: ./missing.svg", { exact: true }).waitFor();
        const remoteMissing = page.getByText(`Missing image: ${remote}`, { exact: true });
        await remoteMissing.waitFor();
        expect(await remoteMissing.getAttribute("aria-label")).toContain("Remote map");
        const local = page.locator('img[alt="Local map"]');
        await local.evaluate(element => { (element as HTMLElement).dataset.testIdentity = "original"; });
        const initial = counts();
        const firstLine = page.locator(".cm-line").filter({ hasText: "Type here" });
        await firstLine.click();
        await page.keyboard.press("End");
        await page.keyboard.type("x".repeat(40));
        for (let index = 0; index < 10; index++) {
            await page.keyboard.press("ArrowLeft");
            await page.keyboard.press("ArrowRight");
        }
        expect(counts()).toEqual(initial);
        expect(await local.getAttribute("data-test-identity")).toBe("original");
        const wikiMissing = page.locator(".cm-note-block-widget").filter({ hasText: "Missing image: ./wiki-missing.svg" });
        await wikiMissing.getByRole("button", { name: "Edit source" }).click();
        await page.locator(".cm-line").filter({ hasText: "![[./wiki-missing.svg]]" }).waitFor();
        await firstLine.click();
        await wikiMissing.getByRole("button", { name: "Edit source" }).waitFor();
        expect(counts()).toEqual(initial);
        const grip = page.locator(".cm-note-image-frame").filter({ has: local }).getByRole("button", { name: "Resize image" });
        await grip.focus();
        await page.keyboard.press("ArrowRight");
        expect(await local.evaluate(element => (element as HTMLElement).style.width)).toBe("90px");
        await firstLine.click();
        await page.keyboard.press(`${process.platform === "darwin" ? "Meta" : "Control"}+Z`);
        expect(await local.evaluate(element => (element as HTMLElement).style.width)).toBe("80px");
        for (const alt of ["Missing map", "Remote map"]) {
            const image = page.locator(`img[alt="${alt}"]`);
            const resize = page.locator(".cm-note-image-frame").filter({ has: image }).getByRole("button", { name: "Resize image" });
            await resize.focus();
            await page.keyboard.press("ArrowRight");
            expect(await image.evaluate(element => (element as HTMLElement).style.width)).toBe("34px");
            await firstLine.click();
            await page.keyboard.press(`${process.platform === "darwin" ? "Meta" : "Control"}+Z`);
            expect(await image.evaluate(element => (element as HTMLElement).style.width)).toBe("");
        }
        expect(counts()).toEqual(initial);
        expect(await local.getAttribute("data-test-identity")).toBe("original");
        await waitFor(() => store.read(note.id)!.text.includes("x".repeat(40)));
        const saved = store.read(note.id)!;
        store.save({ id: note.id, baseRev: saved.headRev, text: `Remote edit\n\n${saved.text}`, author: "editor:test" });
        await page.locator(".cm-line").filter({ hasText: "Remote edit" }).waitFor({ state: "attached", timeout: 5000 });
        expect(counts()).toEqual(initial);
        expect(await local.getAttribute("data-test-identity")).toBe("original");
        const body = page.locator(".notes-note-body");
        await body.evaluate(element => { element.scrollTop = element.scrollHeight; });
        await page.waitForTimeout(500);
        expect(await local.count()).toBe(0);
        await body.evaluate(element => { element.scrollTop = 0; });
        await remoteMissing.waitFor();
        for (const key of ["./missing.svg", "remote", "./wiki-missing.svg", "./callout-missing.svg"]) {
            expect(requests.get(key)).toBe(1);
        }
        await page.reload();
        await page.getByRole("button", { name: "Image requests", exact: false }).click();
        await waitFor(() => ["./missing.svg", "remote", "./wiki-missing.svg", "./callout-missing.svg"].every(key => requests.get(key) === 2));
        const uploadText = store.read(note.id)!.text;
        await page.locator('.notes-editor input[type="file"][accept=".md,image/*"]').setInputFiles([
            { name: "image-test.md", mimeType: "text/markdown", buffer: Buffer.from(uploadText) },
            { name: "missing.svg", mimeType: "image/svg+xml", buffer: Buffer.from(svg) },
        ]);
        await waitFor(() => requests.get("./missing.svg") === 3);
        await page.locator('img[alt="Missing map"]').waitFor({ state: "visible" });
        await page.waitForTimeout(1500);
        expect(requests.get("./missing.svg")).toBe(3);
        expect(requests.get("remote")).toBe(3);
        const beforeSourceChange = store.read(note.id)!;
        store.save({
            id: note.id,
            baseRev: beforeSourceChange.headRev,
            text: beforeSourceChange.text.replace("./missing.svg", "./changed-missing.svg"),
            author: "editor:test",
        });
        await waitFor(() => requests.get("./changed-missing.svg") === 1);
        await page.getByText("Missing image: ./changed-missing.svg", { exact: true }).waitFor();
        expect(requests.get("remote")).toBe(3);
        const changed = store.read(note.id)!;
        store.save({ id: note.id, baseRev: changed.headRev, text: changed.text.replace("./changed-missing.svg", "./other-missing.svg"), author: "editor:test" });
        await waitFor(() => requests.get("./other-missing.svg") === 1);
        const other = store.read(note.id)!;
        store.save({ id: note.id, baseRev: other.headRev, text: other.text.replace("./other-missing.svg", "./changed-missing.svg"), author: "editor:test" });
        await waitFor(() => requests.get("./changed-missing.svg") === 2);
        const beforeDuplicates = store.read(note.id)!;
        const duplicates = "![Duplicate one](./duplicate.svg)\n\n![Duplicate two](./duplicate.svg)\n\n";
        store.save({ id: note.id, baseRev: beforeDuplicates.headRev, text: beforeDuplicates.text.replace("Remote edit\n\n", `Remote edit\n\n${duplicates}`), author: "editor:test" });
        await waitFor(() => requests.get("./duplicate.svg") === 1);
        await page.getByText("Missing image: ./duplicate.svg").nth(1).waitFor();
        const two = store.read(note.id)!;
        store.save({ id: note.id, baseRev: two.headRev, text: two.text.replace("![Duplicate one](./duplicate.svg)", "![Duplicate one](./duplicate-new.svg)"), author: "editor:test" });
        await waitFor(() => requests.get("./duplicate-new.svg") === 1);
        const changedDuplicate = store.read(note.id)!;
        store.save({ id: note.id, baseRev: changedDuplicate.headRev, text: changedDuplicate.text.replace("![Duplicate one](./duplicate-new.svg)", "![Duplicate one](./duplicate.svg)"), author: "editor:test" });
        await waitFor(() => requests.get("./duplicate.svg") === 2);
        await body.evaluate(element => { element.scrollTop = element.scrollHeight; });
        await page.waitForTimeout(300);
        await body.evaluate(element => { element.scrollTop = 0; });
        await page.getByText("Missing image: ./duplicate.svg").first().waitFor();
        expect(requests.get("./duplicate.svg")).toBe(2);
    } finally {
        await browser.close();
        server.stop(true);
        store.close();
        rmSync(directory, { recursive: true, force: true });
    }
}, 45_000);
