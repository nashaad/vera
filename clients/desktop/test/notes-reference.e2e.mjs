// Drags a note from the Notes tree onto a chat composer and onto the New Chat composer, each in a fresh trial,
// and checks the reference each leaves and that Cmd+Z removes it.
// Run with: node clients/desktop/test/notes-reference.e2e.mjs
// A local provider accepts the session's first prompt; the trial home points its only model at it.

import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

import { configureFauxHome, streamChunk, until } from "./faux-home.mjs";
import { closeApp, MODIFIER, press, startTrial } from "./trial.mjs";

const REPLY = "Crows sail past the reef.";
const TITLE = "Crow plan";
const BODY = "Secret body text that must not be pasted";
const REFERENCE = /Note "Crow plan" \(id [^)]+\)/;
// When set, the window is captured after each drop into this folder.
const SHOTS = process.env.VERA_E2E_SHOTS;

const provider = createServer((request, response) => {
    if (request.method === "GET" && request.url.endsWith("/models")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: [{ id: "crow-0" }] }));
        return;
    }
    let raw = "";
    request.on("data", (part) => { raw += part; });
    request.on("end", () => {
        const body = JSON.parse(raw);
        const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
        if (body.stream === false) {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify({
                id: "reply",
                model: body.model,
                choices: [{ index: 0, message: { role: "assistant", content: REPLY }, finish_reason: "stop" }],
                usage,
            }));
            return;
        }
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(streamChunk(body.model, { content: REPLY }));
        response.write(`data: ${JSON.stringify({ id: "reply", object: "chat.completion.chunk", model: body.model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage })}\n\n`);
        response.end("data: [DONE]\n\n");
    });
});

// Mouse events alone do not start a native drag in Electron. The Notes page is its own frame, so the drag
// starts in that frame's session with the drag intercepted, and the drop is delivered to the composer.
async function dragNoteOnto(page, row, target) {
    const from = await row.boundingBox();
    const to = await target.boundingBox();
    assert.ok(from && to, "the note row and the composer input must have boxes");
    const notesFrame = page.frames().find((frame) => frame.url().includes("/x/vera.notes/notes") && !frame.url().includes("/api/"));
    assert.ok(notesFrame, "the Notes page must be a frame of the window");
    const frameBox = await page.locator('iframe.browser-frame[title="Notes"]:visible').first().boundingBox();
    const source = await page.context().newCDPSession(notesFrame);
    const cdp = await page.context().newCDPSession(page);
    let dragData;
    cdp.on("Input.dragIntercepted", (event) => { dragData = event.data; });
    await cdp.send("Input.setInterceptDrags", { enabled: true });
    const start = { x: from.x + from.width / 2 - frameBox.x, y: from.y + from.height / 2 - frameBox.y };
    const over = { x: to.x + to.width / 2, y: to.y + to.height / 2 };
    const mouse = (session, type, at, extra = {}) => session.send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", clickCount: 1, ...extra });
    await mouse(source, "mouseMoved", start);
    await mouse(source, "mousePressed", start);
    for (let step = 1; step <= 6; step += 1) {
        await mouse(source, "mouseMoved", { x: start.x + step * 4, y: start.y + step * 4 }, { buttons: 1 });
    }
    await mouse(cdp, "mouseMoved", over, { buttons: 1 });
    await until("the page to start the drag", async () => dragData !== undefined);
    await cdp.send("Input.dispatchDragEvent", { type: "dragEnter", x: over.x, y: over.y, data: dragData });
    for (let step = 0; step < 5; step += 1) {
        await cdp.send("Input.dispatchDragEvent", { type: "dragOver", x: over.x + step, y: over.y, data: dragData });
    }
    // Only the composer under the pointer is highlighted, not every mounted composer.
    await page.locator(".composer:visible[data-dropping='true']").waitFor({ timeout: 10_000 });
    assert.equal(await page.locator(".composer[data-dropping='true']").count(), 1, "one composer must be highlighted");
    await cdp.send("Input.dispatchDragEvent", { type: "drop", x: over.x, y: over.y, data: dragData });
    await mouse(cdp, "mouseReleased", over);
    await cdp.send("Input.setInterceptDrags", { enabled: false });
    await cdp.detach();
    await source.detach();
}

async function openNotesWithNote(app, page) {
    // Notes opens in the right pane, beside the center content.
    if (await page.locator('[data-location="rightPane"]').count() === 0) await press(app, "B", [MODIFIER, "alt"]);
    await page.locator('[data-location="rightPane"] [data-pane-launcher]').click();
    const launcher = page.locator('[role="listbox"] input');
    await launcher.waitFor({ timeout: 5_000 });
    await launcher.fill("Notes");
    await page.locator("[data-pane-option]").filter({ hasText: "Notes" }).first().click();
    await launcher.waitFor({ state: "detached", timeout: 5_000 });
    const notes = page.frameLocator('iframe.browser-frame[title="Notes"]:visible').first();
    await notes.locator(".notes-page").waitFor({ timeout: 45_000 });

    // Create the note in the pane: a title, and a body the drop must not copy.
    await notes.locator('.notes-tree-item[data-key=""]').first().click({ button: "right" });
    await notes.getByRole("menuitem", { name: "New note", exact: true }).click();
    const editor = notes.frameLocator("iframe.notes-tab-editor").locator('.cm-content[contenteditable="true"]');
    await editor.waitFor({ timeout: 30_000 });
    await notes.locator(".notes-title").fill(TITLE);
    await editor.click();
    await page.keyboard.type(BODY);
    const row = notes.locator(".notes-tree-item").filter({ hasText: TITLE }).first();
    await row.waitFor({ timeout: 30_000 });
    return { notes, row };
}

async function launchWindow(trial, folder) {
    const app = await trial.launch();
    await app.evaluate(({ dialog }, folder) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
    }, folder);
    const page = await app.firstWindow();
    await page.waitForSelector('.app[data-sessions="0"]', { timeout: 45_000 });
    await trial.waitForHost();
    return { app, page };
}

// A chat composer with text before the drop: the caret sits inside "keep", so the reference goes after that word.
async function chatScenario(provider) {
    const trial = startTrial();
    let app;
    let page;
    try {
        configureFauxHome(trial.home, provider.address().port);
        const folder = join(trial.home, "..", "work");
        mkdirSync(folder, { recursive: true });
        ({ app, page } = await launchWindow(trial, folder));

        await page.getByRole("button", { name: /No folder/ }).click();
        await page.getByRole("menuitem", { name: /Open folder/ }).click();
        const composer = page.locator(".composer-inner:visible");
        await composer.locator('.context-chips .chip-label:text-is("work")').waitFor();
        await composer.locator(".composer-input").fill("Hello crow");
        await composer.locator(".composer-input").press("Enter");
        await page.waitForSelector('[data-session][data-phase="attached"]', { timeout: 45_000 });
        await page.waitForSelector(`text=${REPLY}`, { timeout: 30_000 });

        const { row } = await openNotesWithNote(app, page);
        const input = page.locator(".composer-inner:visible .composer-input");
        await input.click();
        await page.keyboard.type("keep me");
        await page.keyboard.press("Home");
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press("ArrowRight");

        await dragNoteOnto(page, row, input);
        const expected = /^keep Note "Crow plan" \(id [^)]+\) me$/;
        await until("the reference after the word keep", async () => expected.test(await input.inputValue()));
        const text = await input.inputValue();
        assert.ok(!text.includes(BODY), `the note body must not be pasted, got ${JSON.stringify(text)}`);
        assert.match(text, REFERENCE);
        assert.equal(await page.locator(".composer[data-dropping='true']").count(), 0, "the drop highlight must clear after the drop");

        // Cmd+Z removes the reference and leaves the typed words.
        await input.focus();
        await page.keyboard.press("Meta+KeyZ");
        await until("Cmd+Z to remove the reference", async () => (await input.inputValue()) === "keep me");
        console.log("chat composer: reference inserted mid-word, Cmd+Z removed it");
        if (SHOTS) await page.screenshot({ path: join(SHOTS, "chat-after-undo.png") });

        await closeApp(app);
        await trial.cleanup();
    } catch (error) {
        if (app) await closeApp(app).catch(() => {});
        await trial.cleanup().catch(() => {});
        throw error;
    }
}

// The New Chat composer takes the drop too; the reference lands at the end of the typed text.
async function draftScenario(provider) {
    const trial = startTrial();
    let app;
    let page;
    try {
        configureFauxHome(trial.home, provider.address().port);
        const folder = join(trial.home, "..", "work");
        mkdirSync(folder, { recursive: true });
        ({ app, page } = await launchWindow(trial, folder));

        const { row } = await openNotesWithNote(app, page);
        const input = page.locator(".composer-inner:visible .composer-input");
        await input.click();
        await page.keyboard.type("draft words");

        await dragNoteOnto(page, row, input);
        await until("the reference in the New Chat composer", async () => /^draft words Note "Crow plan" \(id [^)]+\) $/.test(await input.inputValue()));
        const text = await input.inputValue();
        assert.ok(!text.includes(BODY), `the note body must not be pasted, got ${JSON.stringify(text)}`);
        assert.equal(await page.locator(".composer[data-dropping='true']").count(), 0, "the drop highlight must clear after the drop");
        console.log("New Chat composer: reference inserted at the end of the typed text");
        if (SHOTS) await page.screenshot({ path: join(SHOTS, "new-chat-after-drop.png") });

        await closeApp(app);
        await trial.cleanup();
    } catch (error) {
        if (app) await closeApp(app).catch(() => {});
        await trial.cleanup().catch(() => {});
        throw error;
    }
}

try {
    if (SHOTS) mkdirSync(SHOTS, { recursive: true });
    await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
    await chatScenario(provider);
    await draftScenario(provider);
    console.log("notes-reference.e2e passed");
} catch (error) {
    console.error(error);
    process.exitCode = 1;
} finally {
    provider.close();
}
