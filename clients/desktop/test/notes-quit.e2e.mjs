import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";

import { configureFauxHome } from "./faux-home.mjs";
import { closeApp, startTrial } from "./trial.mjs";

const provider = createServer((request, response) => {
    request.resume();
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ data: [{ id: "crow-0" }] }));
});
const trial = startTrial();
const word = `crow${randomUUID().replaceAll("-", "")}`;

async function notesWindow(app, open) {
    const page = await app.firstWindow();
    await page.waitForSelector('.app[data-sessions="0"]', { timeout: 45_000 });
    await trial.waitForHost();
    const entry = page.locator('[data-extension-page="/x/vera.notes/notes"]');
    await entry.waitFor({ timeout: 45_000 });
    if (open) await entry.click();
    const notes = page.frameLocator('iframe.browser-frame[title="Notes"]:visible').first();
    const editor = notes.frameLocator("iframe.notes-tab-editor").locator('.cm-content[contenteditable="true"]');
    return { page, entry, notes, editor };
}

async function selectedNote(notes) {
    const src = await notes.locator("iframe.notes-tab-editor").getAttribute("src");
    return new URL(src, "http://localhost").searchParams.get("note");
}

// Route restoration runs after load, so the current page settles a moment later.
async function waitForPageToSettle(locator, expected) {
    for (let attempt = 0; attempt < 200; attempt += 1) {
        if (await locator.getAttribute("aria-current") === expected) return;
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error("page never settled");
}

try {
    await new Promise((resolve, reject) => {
        provider.once("error", reject);
        provider.listen(0, "127.0.0.1", resolve);
    });
    configureFauxHome(trial.home, provider.address().port);

    let app = await trial.launch();
    let view = await notesWindow(app, true);
    await view.notes.getByRole("button", { name: "New", exact: true }).click();
    await view.notes.getByRole("menuitem", { name: "New note" }).click();
    await view.editor.waitFor({ timeout: 30_000 });
    await view.editor.click();
    await view.editor.pressSequentially(word);
    await closeApp(app);

    app = await trial.launch();
    view = await notesWindow(app, false);
    await view.editor.getByText(word).waitFor({ timeout: 30_000 });
    // The draft is a saved note by the time the desktop quits, so it comes back under that id.
    const id = await selectedNote(view.notes);
    assert.notEqual(id, "");
    await view.page.locator('[data-extension-page="/x/vera.artifacts/artifacts"]').click();
    await view.page.locator('iframe.browser-frame[title="Artifacts"]:visible').first().waitFor();
    await closeApp(app);

    app = await trial.launch();
    view = await notesWindow(app, false);
    await waitForPageToSettle(view.entry, null);
    await view.entry.click();
    await view.editor.getByText(word).waitFor({ timeout: 30_000 });
    assert.equal(await selectedNote(view.notes), id);
    const title = await view.notes.locator('[role="tab"][aria-selected="true"] .notes-tab-title').innerText();
    await view.notes.getByRole("button", { name: `Close ${title}`, exact: true }).click({ force: true });
    // The note was saved by the time its tab closed, so the Home list shows it.
    await view.notes.locator(".notes-home-row").filter({ hasText: "Untitled note" }).first().waitFor({ timeout: 30_000 });
    await closeApp(app);

    app = await trial.launch();
    view = await notesWindow(app, false);
    await view.notes.locator(".notes-home-row").filter({ hasText: "Untitled note" }).first().waitFor({ timeout: 30_000 });
    assert.equal(await view.notes.locator("iframe.notes-tab-editor").count(), 0);
    console.log("notes quit e2e passed");
} finally {
    try {
        await trial.cleanup();
    } finally {
        provider.closeAllConnections();
        if (provider.listening) await new Promise((resolve, reject) => provider.close((error) => error ? reject(error) : resolve()));
    }
}
