import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "../../clients/desktop/node_modules/playwright-core/index.mjs";
import { NotesStore } from "../../extensions/notes/store.ts";

const directory = mkdtempSync(join(tmpdir(), "notes-draft-editor-"));
const store = NotesStore.open(join(directory, "notes.sqlite"));
const pageHtml = Bun.file(join(import.meta.dir, "live.html"));
let createBody: { title: string; text: string } | undefined;
let createdId: string | undefined;
let releaseCreate: (() => void) | undefined;
let createGate = new Promise<void>(resolve => { releaseCreate = resolve; });

function resetCreate() {
    createBody = undefined;
    createdId = undefined;
    createGate = new Promise<void>(resolve => { releaseCreate = resolve; });
}

const shell = `<!doctype html><html><body><div id="host"></div><script>
const iframe = document.createElement("iframe");
iframe.title = "Notes editor";
iframe.style.cssText = "width:900px;height:600px";
const local = { text: "", ensure() { return ensure(); } };
iframe.draftNote = local;
let body = "", id = "", pending;
function ensure() {
    if (id) return Promise.resolve();
    if (pending) return pending;
    const firstText = body;
    pending = fetch("/create", {
        method: "POST", headers: {"Content-Type": "application/json"}, keepalive: true,
        body: JSON.stringify({title: "Untitled note", text: firstText}),
    }).then(r => r.json()).then(note => {
        id = note.id;
        local.id = id;
        local.text = firstText;
    }).finally(() => { pending = undefined; });
    return pending;
}
iframe.addEventListener("notes-edit", event => {
    body = event.detail;
    if (!id) void ensure();
});
document.getElementById("host").append(iframe);
iframe.src = "/editor?new=1";
window.flushEditor = () => iframe.contentWindow.noteTab.flush();
window.loaded = new Promise(resolve => iframe.addEventListener("load", resolve, {once: true}));
<\/script></body></html>`;

const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
        const url = new URL(request.url);
        if (url.pathname === "/shell") return new Response(shell, { headers: { "content-type": "text/html" } });
        if (url.pathname === "/editor") return new Response(pageHtml, { headers: { "content-type": "text/html" } });
        if (url.pathname === "/release") {
            releaseCreate?.();
            return Response.json({ ok: true });
        }
        const data = request.method === "POST" ? await request.json() as Record<string, unknown> : {};
        if (url.pathname === "/create") {
            createBody = { title: String(data.title), text: String(data.text) };
            await createGate;
            const note = store.create({ title: createBody.title, text: createBody.text, author: "person" });
            createdId = note.id;
            return Response.json({ id: note.id });
        }
        if (url.pathname === "/head") return Response.json(store.headState(String(data.id)));
        if (url.pathname === "/read") {
            const note = store.read(String(data.id))!;
            return Response.json({ rev: note.headRev, title: note.title, text: note.text });
        }
        if (url.pathname === "/conflicts") {
            return Response.json({ conflicts: store.conflicts(String(data.id), { state: "open" }).conflicts, next_before: null });
        }
        if (url.pathname === "/save") {
            return Response.json(store.save({
                id: String(data.id), baseRev: Number(data.base_rev ?? data.baseRev), text: String(data.text), author: "person",
            }));
        }
        return new Response(null, { status: 404 });
    },
});

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
    const context = await browser.newContext({ viewport: { width: 1080, height: 720 } });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));

    resetCreate();
    await page.goto(server.url + "shell");
    const frame = page.frame({ url: /\/editor\?new=1/ })!;
    await frame.locator(".cm-content").waitFor();
    await frame.locator(".cm-line").first().click();
    await page.keyboard.type("H");
    for (let attempt = 0; attempt < 100 && createBody === undefined; attempt++) await Bun.sleep(20);
    assert.deepEqual(createBody, { title: "Untitled note", text: "H" });
    // Let autosave start while the create is still pending, then keep typing.
    await Bun.sleep(1000);
    await page.keyboard.type("i");
    await page.evaluate(() => { (window as unknown as { flushing: Promise<boolean> }).flushing = (window as unknown as { flushEditor(): Promise<boolean> }).flushEditor(); });
    await Bun.sleep(50);
    assert.ok((await page.request.post(server.url + "release")).ok());
    const flushed = await page.evaluate(() => (window as unknown as { flushing: Promise<boolean> }).flushing);
    assert.equal(flushed, true);
    assert.equal(store.read(createdId!)?.text, "Hi");
    console.log("pending create path: passed");

    resetCreate();
    const blankPage = await context.newPage();
    const blankErrors: string[] = [];
    blankPage.on("pageerror", error => blankErrors.push(error.message));
    await blankPage.goto(server.url + "shell");
    const blank = blankPage.frame({ url: /\/editor\?new=1/ })!;
    await blank.locator(".cm-content").waitFor();
    await blank.locator(".cm-line").first().click();
    await blankPage.keyboard.press("Enter");
    for (let attempt = 0; attempt < 100 && createBody === undefined; attempt++) await Bun.sleep(20);
    assert.deepEqual(createBody, { title: "Untitled note", text: "\n" });
    await blankPage.evaluate(() => { (window as unknown as { flushing: Promise<boolean> }).flushing = (window as unknown as { flushEditor(): Promise<boolean> }).flushEditor(); });
    await Bun.sleep(50);
    assert.ok((await blankPage.request.post(server.url + "release")).ok());
    const blankFlushed = await blankPage.evaluate(() => (window as unknown as { flushing: Promise<boolean> }).flushing);
    assert.equal(blankFlushed, true);
    assert.equal(store.read(createdId!)?.text, "\n");
    assert.deepEqual(blankErrors, []);
    assert.deepEqual(errors, []);
    console.log("draft editor path: passed");
    await context.close();
} finally {
    await browser.close();
    server.stop(true);
}
