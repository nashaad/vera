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

async function openNotes(app) {
    const page = await app.firstWindow();
    await page.waitForSelector('.app[data-sessions="0"]', { timeout: 45_000 });
    await trial.waitForHost();
    const entry = page.locator('[data-extension-page="/x/vera.notes/notes"]');
    await entry.waitFor({ timeout: 45_000 });
    await entry.click();
    return page.frameLocator('main[data-page="extension"] iframe.browser-frame');
}

try {
    await new Promise((resolve, reject) => {
        provider.once("error", reject);
        provider.listen(0, "127.0.0.1", resolve);
    });
    configureFauxHome(trial.home, provider.address().port);

    const app = await trial.launch();
    const notes = await openNotes(app);
    await notes.getByRole("button", { name: "New", exact: true }).click();
    await notes.getByRole("menuitem", { name: "New note" }).click();
    const editor = notes.locator('.cm-content[contenteditable="true"]');
    await editor.waitFor({ timeout: 30_000 });
    await editor.click();
    await editor.pressSequentially(word);
    await closeApp(app);

    const reopened = await trial.launch();
    const restored = await openNotes(reopened);
    await restored.getByRole("button", { name: "Untitled note" }).click({ timeout: 30_000 });
    await restored.locator('.cm-content[contenteditable="true"]').getByText(word).waitFor({ timeout: 30_000 });
    console.log("notes quit e2e passed");
} finally {
    try {
        await trial.cleanup();
    } finally {
        provider.closeAllConnections();
        if (provider.listening) await new Promise((resolve, reject) => provider.close((error) => error ? reject(error) : resolve()));
    }
}
