import { createServer } from "node:http";

import { configureFauxHome, until } from "./faux-home.mjs";
import { startTrial } from "./trial.mjs";

const provider = createServer((request, response) => {
    request.resume();
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ data: [{ id: "crow-0" }] }));
});
const trial = startTrial();
let app;
let appProcess;
let hostPid;

try {
    await new Promise((resolve, reject) => {
        provider.once("error", reject);
        provider.listen(0, "127.0.0.1", resolve);
    });
    configureFauxHome(trial.home, provider.address().port);
    app = await trial.launch();
    appProcess = app.process();
    const page = await app.firstWindow();
    await page.waitForSelector('.app[data-sessions="0"]', { timeout: 45_000 });
    hostPid = await trial.waitForHost();
    await page.locator('[data-extension-page="/x/vera.notes/notes"]').click({ timeout: 45_000 });
    const notes = page.frameLocator('iframe.browser-frame[src*="/x/vera.notes/notes"]');
    await notes.getByRole("button", { name: "New", exact: true }).waitFor({ timeout: 45_000 });
    let inner;
    await until("Notes page", () => {
        inner = page.frames().find((frame) => frame.url().includes("/x/vera.notes/notes"));
        return inner !== undefined;
    });
    let prefix;
    await until("Notes API", async () => {
        prefix = await inner.evaluate(() => {
            const entry = performance.getEntriesByType("resource").find((item) => /\/discover$/.test(item.name));
            return entry?.name.replace(/discover$/, "");
        });
        return prefix !== undefined;
    });
    for (const [title, text] of [["Source A", "Crow alpha"], ["Source B", "Crow bravo"], ["Source C", "Crow charlie"]]) {
        await inner.evaluate(async ({ url, title, text }) => {
            const response = await fetch(`${url}create`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ title, text }),
            });
            if (!response.ok) throw new Error(`Note creation failed: ${response.status}`);
        }, { url: prefix, title, text });
    }
    await page.locator("[data-page-reload]").first().click();
    await notes.getByRole("button", { name: "New", exact: true }).waitFor({ timeout: 45_000 });
    for (const [title, text] of [["Source A", "Crow alpha"], ["Source B", "Crow bravo"], ["Source C", "Crow charlie"]]) {
        await notes.locator(".notes-row", { hasText: title }).first().click({ timeout: 30_000 });
        await until(`${title} opens`, async () => await notes.locator(".notes-title").inputValue() === title);
        await notes.getByRole("button", { name: "Open with" }).click();
        await notes.getByRole("menuitemradio", { name: /Markdown source/ }).click();
        const frame = page.locator('iframe[src*="/x/vera.notes-source/source"]');
        await frame.waitFor({ state: "visible", timeout: 10_000 });
        const source = page.frameLocator('iframe[src*="/x/vera.notes-source/source"]');
        await source.locator(".cm-content").getByText(text).waitFor({ state: "visible", timeout: 10_000 });
        if (await frame.getAttribute("data-annex-theme-pending") !== null) throw new Error(`${title} remains hidden for its theme.`);
    }
    console.log("notes source entry e2e passed");
} finally {
    try {
        await trial.cleanup();
        if (trial.hostPid() !== undefined) throw new Error("Trial host remains alive.");
        if (appProcess && appProcess.exitCode === null && appProcess.signalCode === null) throw new Error("Trial app remains alive.");
        console.log(`trial app ${appProcess?.pid ?? "not started"} and host ${hostPid ?? "not started"} exited`);
    } finally {
        provider.closeAllConnections();
        if (provider.listening) await new Promise((resolve, reject) => provider.close((error) => error ? reject(error) : resolve()));
    }
}
