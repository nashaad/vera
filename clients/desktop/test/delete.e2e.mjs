// Deletes one chat from the sidebar row menu: the confirmation names the chat, the row
// leaves the sidebar, and a chat that is still working offers Stop and move to Trash.

import { createServer } from "node:http";

import { configureFauxHome, streamChunk, until } from "./faux-home.mjs";
import { MODIFIER, press, startTrial } from "./trial.mjs";

const REPLY = "The crow has counted the doubloons.";
const WORKING = "The crow is still counting.";
let turns = 0;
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
                id: "reply", model: body.model,
                choices: [{ index: 0, message: { role: "assistant", content: REPLY }, finish_reason: "stop" }], usage,
            }));
            return;
        }
        turns += 1;
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(streamChunk(body.model, { content: turns === 1 ? REPLY : WORKING }));
        // Later answers stay open; the e2e deletes that chat while it is still working.
        if (turns === 1) {
            response.write(`data: ${JSON.stringify({ id: "reply", object: "chat.completion.chunk", model: body.model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage })}\n\n`);
            response.end("data: [DONE]\n\n");
        }
    });
});

const trial = startTrial();
let failed = false;
let page;
let hostPid;
try {
    await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
    configureFauxHome(trial.home, provider.address().port);
    const app = await trial.launch();
    page = await app.firstWindow();
    await page.waitForSelector('.app[data-sessions="0"]', { timeout: 45_000 });
    hostPid = await trial.waitForHost();
    const rowMenu = async (id, label) => {
        const item = page.locator(`.session-item:has(.session-row[data-session="${id}"])`);
        await item.hover();
        await item.locator(".session-more").click();
        await page.getByRole("menuitem", { name: label, exact: true }).click();
    };
    const sheetTitle = () => page.locator(".session-sheet-title");

    const homeComposer = page.locator('.home-composer .composer-input');
    await homeComposer.fill("Count the doubloons");
    await homeComposer.press("Enter");
    await page.getByText(REPLY, { exact: true }).waitFor({ timeout: 30_000 });
    await page.locator('.composer-input[placeholder="Reply to Vera"]').waitFor({ timeout: 15_000 });
    const first = await page.locator(".transcript-scroll").getAttribute("data-session");
    const firstRow = page.locator(`.session-row[data-session="${first}"]`);
    const name = (await firstRow.locator(".session-name").innerText()).trim();
    await rowMenu(first, "Delete Session…");
    await sheetTitle().waitFor({ timeout: 10_000 });
    if ((await sheetTitle().innerText()).trim() !== `Move ${name} to Trash?`) throw new Error("The confirmation does not name the chat");
    if (await page.getByText("The conversation and its saved images can be recovered from the system Trash.").count() !== 1) throw new Error("The confirmation does not say where the chat goes");
    await page.getByRole("button", { name: "Move to Trash", exact: true }).click();
    await page.getByText("The conversation is open in Vera and still in use. Moving it to the Trash closes it first.").waitFor({ timeout: 15_000 });
    await page.getByRole("button", { name: "Close and move to Trash", exact: true }).click();
    await page.waitForSelector(`.session-row[data-session="${first}"]`, { state: "detached", timeout: 20_000 });
    await page.waitForSelector('.toast-text:has-text("Moved to the Trash")', { timeout: 15_000 });
    await page.waitForSelector('main[data-page="home"]', { timeout: 10_000 });
    await page.waitForSelector('.app[data-sessions="0"]', { timeout: 10_000 });
    console.log("delete e2e: plain delete passed");

    await press(app, "N", [MODIFIER]);
    await page.locator(".home-composer .composer-input").waitFor({ timeout: 10_000 });
    await page.locator(".home-composer .composer-input").fill("Keep counting");
    await page.locator(".home-composer .composer-input").press("Enter");
    await page.getByText(WORKING, { exact: true }).waitFor({ timeout: 30_000 });
    const workingRow = page.locator('.session-row[data-status="working"]').first();
    await workingRow.waitFor({ timeout: 15_000 });
    const busy = await workingRow.getAttribute("data-session");
    await rowMenu(busy, "Delete Session…");
    await page.getByRole("button", { name: "Move to Trash", exact: true }).click();
    await page.getByText("The conversation is still working. Moving it to the Trash stops it first.").waitFor({ timeout: 15_000 });
    await page.getByRole("button", { name: "Stop and move to Trash", exact: true }).click();
    await page.waitForSelector(`.session-row[data-session="${busy}"]`, { state: "detached", timeout: 30_000 });
    await page.waitForSelector('main[data-page="home"]', { timeout: 10_000 });
    console.log("delete e2e: working session stopped and deleted");
    console.log("delete e2e passed");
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
            console.log(`delete e2e: trial host ${hostPid} exited`);
        }
    }
}
process.exit(failed ? 1 : 0);
