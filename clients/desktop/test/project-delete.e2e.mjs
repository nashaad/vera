// Deletes a project from its row menu: the sheet names the project, the row and its coordinator
// leave the sidebar, and the project's folder moves to the Projects .trash folder in the home.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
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
    const coordinator = await page.locator(".transcript-scroll").getAttribute("data-session");
    await page.locator('.nav-row[data-page="projects"]').click();
    const row = page.locator('.project-row[data-project]');
    await row.waitFor({ timeout: LONG_TIMEOUT });
    const projectId = await row.getAttribute("data-project");
    const projectFolder = join(trial.home, "extension-data", "vera.projects", "projects", projectId);
    const trashFolder = join(trial.home, "extension-data", "vera.projects", ".trash", projectId);
    if (!existsSync(join(projectFolder, "project.json"))) throw new Error(`No project record at ${projectFolder}`);
    console.log(`project delete e2e: created ${projectId} with coordinator ${coordinator}`);

    await page.locator(".project-item").hover();
    await page.getByRole("button", { name: "Crow chart menu", exact: true }).click();
    const labels = await page.getByRole("menuitem").allInnerTexts();
    console.log(`project delete e2e: row menu holds ${labels.map((label) => label.trim()).join(", ")}`);
    await page.getByRole("menuitem", { name: "Delete Project…", exact: true }).click();
    const title = page.getByText("Delete Crow chart?", { exact: true });
    await title.waitFor({ timeout: 10_000 });
    console.log("project delete e2e: the sheet names the project");
    const focusedIn = await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 80));
    console.log(`project delete e2e: focus after the sheet opens is ${focusedIn}`);
    await page.keyboard.press("Enter");

    await page.waitForSelector(`.project-row[data-project="${projectId}"]`, { state: "detached", timeout: LONG_TIMEOUT });
    await page.waitForSelector('.toast-text:has-text("Project deleted")', { timeout: LONG_TIMEOUT });
    await page.waitForSelector('main[data-page="projects"]', { timeout: LONG_TIMEOUT });
    await page.waitForSelector(`.session-row[data-session="${coordinator}"]`, { state: "detached", timeout: LONG_TIMEOUT });
    const toast = (await page.locator(".toast-text").first().innerText()).trim();
    console.log(`project delete e2e: row and coordinator gone, the Projects page stays, toast says "${toast}"`);
    if (existsSync(projectFolder)) throw new Error("The project folder is still in projects/");
    if (!existsSync(join(trashFolder, "project.json"))) throw new Error(`The project record is not in ${trashFolder}`);
    console.log("project delete e2e: project folder moved to .trash");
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
