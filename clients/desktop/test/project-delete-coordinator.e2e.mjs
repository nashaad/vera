// Deletes a project's coordinator, then opens the project row. The project panel must open
// with its Threads and Context tabs even though the project has no coordinator left.

import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

import { configureFauxHome, streamChunk } from "./faux-home.mjs";
import { startTrial } from "./trial.mjs";

const LONG_TIMEOUT = 45_000;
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
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(streamChunk(body.model, { content: "The project is ready." }));
        response.write(`data: ${JSON.stringify({ id: "reply", object: "chat.completion.chunk", model: body.model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n\n`);
        response.end("data: [DONE]\n\n");
    });
});

const trial = startTrial();
let failed = false;
let page;
let hostPid;
try {
    await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
    configureFauxHome(trial.home, provider.address().port);
    const configPath = join(trial.home, "config.json");
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    config.experimental = { ...config.experimental, projects: true };
    writeFileSync(configPath, JSON.stringify(config, null, 2));
    const app = await trial.launch();
    page = await app.firstWindow();
    await page.waitForSelector('.app[data-sessions="0"]', { timeout: LONG_TIMEOUT });
    hostPid = await trial.waitForHost();
    await page.locator('.nav-row[data-page="projects"]').click();
    await page.locator(".project-new-button").waitFor({ timeout: LONG_TIMEOUT });
    await page.locator(".project-new-button").click();
    await page.locator('input[placeholder="Project title"]').fill("Crow chart");
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await page.locator('.composer-input[placeholder="Reply to Vera, or type / for commands"]').waitFor({ timeout: LONG_TIMEOUT });
    // The coordinator's first turn may still be running; the sheet then offers to stop it first.
    await page.locator('.nav-row[data-page="projects"]').click();
    await page.locator('.project-row[data-status="idle"]').first()
        .waitFor({ timeout: 15_000 }).catch(() => {});
    await page.locator('.project-row[data-project]').click();

    await page.locator("[data-session-menu]").first().click();
    await page.getByRole("menuitem", { name: "Delete Session…", exact: true }).click();
    await page.getByRole("button", { name: "Move to Trash", exact: true }).click();
    const stop = page.getByRole("button", { name: "Stop and move to Trash", exact: true });
    if (await stop.isVisible().catch(() => false)) await stop.click();
    await page.locator('.nav-row[data-page="projects"]').click();
    await page.waitForSelector('.project-row[title="Crow chart, no coordinator"]', { timeout: LONG_TIMEOUT });
    console.log("project delete e2e: coordinator deleted, project row kept");

    // Open another project's coordinator so the pinned Crow chart row is clicked while a chat is in the center.
    await page.locator(".project-item").hover();
    await page.getByRole("button", { name: "Pin Crow chart", exact: true }).click();
    await page.locator(".project-new-button").click();
    await page.locator('input[placeholder="Project title"]').fill("Heron chart");
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await page.waitForSelector('main[data-page="session"]', { timeout: LONG_TIMEOUT });
    console.log("project delete e2e: center shows a session route before the click");

    await page.locator('[data-location="sidebar"] .project-row[title="Crow chart, no coordinator"]').click();
    await page.waitForSelector('main[data-page="home"]', { timeout: LONG_TIMEOUT });
    console.log("project delete e2e: center is Home after the click");
    let panel;
    for (let attempt = 0; attempt < 100 && panel === undefined; attempt += 1) {
        panel = app.windows().find((candidate) => candidate.url().endsWith("/panel.html"));
        if (panel === undefined) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (panel === undefined) throw new Error("The project panel did not open.");
    await page.waitForSelector('[data-project-tab="threads"]', { timeout: LONG_TIMEOUT });
    await page.waitForSelector('[data-project-tab="context"]', { timeout: LONG_TIMEOUT });
    await panel.locator("body").getByText("No threads yet.").waitFor({ timeout: LONG_TIMEOUT });
    const threads = (await page.locator('[data-project-tab="threads"]').innerText()).trim();
    const context = (await page.locator('[data-project-tab="context"]').innerText()).trim();
    const body = (await panel.locator("body").innerText()).trim().split("\n")[0];
    console.log(`project delete e2e: ${panel.url().split("/").at(-1)} opened with ${threads} and ${context}; panel body says "${body}"`);
    console.log("project delete e2e passed");
} catch (error) {
    failed = true;
    console.error(error);
    if (page !== undefined) console.error("Page text:", await page.locator(".app").first().innerText().catch(() => "unreadable"));
} finally {
    await trial.cleanup();
    provider.closeAllConnections();
    await new Promise((resolve) => provider.close(resolve));
    if (hostPid !== undefined) {
        try {
            process.kill(hostPid, 0);
            console.error(`Trial host ${hostPid} is still running`);
            failed = true;
        } catch (error) {
            if (error.code !== "ESRCH") throw error;
            console.log(`project delete e2e: trial host ${hostPid} exited`);
        }
    }
}
process.exit(failed ? 1 : 0);
