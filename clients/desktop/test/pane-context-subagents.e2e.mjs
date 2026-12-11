import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

import { configureFauxHome, streamChunk, until } from "./faux-home.mjs";
import { startTrial } from "./trial.mjs";

const INITIAL = "Hello crow";
const DESCRIPTION = "Count the doubloons in the hold";
const CHILD_REPLY = "Forty doubloons lie in the hold.";
const MAIN_REPLY = "The crow is waiting on the count.";
const requests = [];
let spawned = false;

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
        const messages = body.messages ?? [];
        requests.push({ stream: body.stream, messages });
        if (body.stream === false) {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify({ id: "reply", model: body.model, choices: [{ index: 0, message: { role: "assistant", content: "Crow notes" }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }));
            return;
        }
        const main = JSON.stringify(messages).includes(INITIAL);
        response.writeHead(200, { "content-type": "text/event-stream" });
        if (main && !spawned && messages.at(-1)?.role === "user") {
            spawned = true;
            const call = { index: 0, id: "call-1", type: "function", function: { name: "async_subagent", arguments: JSON.stringify({ description: DESCRIPTION }) } };
            response.write(streamChunk(body.model, { role: "assistant", tool_calls: [call] }, "tool_calls"));
        } else {
            response.write(streamChunk(body.model, { role: "assistant", content: main ? MAIN_REPLY : CHILD_REPLY }, "stop"));
        }
        response.end("data: [DONE]\n\n");
    });
});

const trial = startTrial();
let page;
let failed = false;
const check = (condition, message) => { if (!condition) throw new Error(message); };
const userText = (request) => {
    const user = request.messages.findLast((message) => message.role === "user");
    return typeof user?.content === "string" ? user.content : JSON.stringify(user?.content ?? "");
};

try {
    await new Promise((resolve, reject) => {
        provider.once("error", reject);
        provider.listen(0, "127.0.0.1", resolve);
    });
    configureFauxHome(trial.home, provider.address().port, "auto");
    const configPath = join(trial.home, "config.json");
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    config.model_assignments.subagents = { ...config.model_assignments.compaction, allow_self: true };
    writeFileSync(configPath, JSON.stringify(config, null, 2));
    const folder = join(trial.trialRoot, "work");
    mkdirSync(folder, { recursive: true });

    const app = await trial.launch();
    await app.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, folder);
    page = await app.firstWindow();
    await page.waitForSelector('.app[data-sessions="0"]', { timeout: 45_000 });
    await trial.waitForHost();
    await page.getByRole("button", { name: /No folder/ }).click();
    await page.getByRole("menuitem", { name: /Open folder/ }).click();
    await page.locator('.context-chips .chip-label:text-is("work")').waitFor();

    const input = page.locator("main .composer-input:visible").first();
    const send = page.locator("main .send-button:visible").first();
    await input.fill(INITIAL);
    await input.press("Enter");
    await page.waitForSelector('[data-session][data-phase="attached"]', { timeout: 45_000 });
    await page.locator(".assistant-text", { hasText: MAIN_REPLY }).last().waitFor({ timeout: 45_000 });
    await until("main turn settled", async () => await send.getAttribute("data-mode") === "send", 45_000);
    await page.locator("[data-session-menu]").click();
    await page.locator(".menu-item", { hasText: "Subagents" }).first().click();

    const pane = page.locator('[data-location="rightPane"]');
    const row = pane.locator('section[aria-label="Finished subagents"] .subagents-row');
    await row.waitFor({ timeout: 45_000 });
    check(await row.count() === 1, "The finished list does not contain one child.");
    const name = await row.locator(".subagent-name").innerText();
    const status = await row.locator(".subagents-status").innerText();
    check(name.includes(DESCRIPTION), `Unexpected child name: ${name}`);
    const add = pane.getByRole("button", { name: "Add to context" });
    await until("list context available", async () => await add.isEnabled());
    await input.fill("Check the shown crew");
    const beforeList = requests.length;
    await add.click();
    await page.locator("main").getByRole("button", { name: "Remove shown subagents" }).waitFor();
    await page.waitForTimeout(750);
    check(requests.length === beforeList, "Adding list context sent a provider request.");
    check(await input.inputValue() === "Check the shown crew", "Adding list context changed the draft.");
    await input.press("Enter");
    await until("list snapshot submitted", () => requests.slice(beforeList).some((request) => {
        const text = userText(request);
        return request.stream !== false && text.includes("Check the shown crew")
            && text.includes("shown subagents") && text.includes(`Done: ${name} (${status})`);
    }), 45_000);
    await until("list turn settled", async () => await send.getAttribute("data-mode") === "send", 45_000);

    await row.click();
    const detail = pane.locator(".subagent-detail");
    await detail.getByText(CHILD_REPLY).waitFor({ timeout: 45_000 });
    await until("detail context available", async () => await add.isEnabled());
    await input.fill("Check the child's report");
    const beforeDetail = requests.length;
    await add.click();
    await page.locator("main").getByRole("button", { name: /Remove last \d+ loaded messages? of/ }).waitFor();
    await page.waitForTimeout(750);
    check(requests.length === beforeDetail, "Adding detail context sent a provider request.");
    check(await input.inputValue() === "Check the child's report", "Adding detail context changed the main draft.");
    check(await detail.locator(".context-chips.attached").count() === 0, "Detail context went to the child composer.");
    await input.press("Enter");
    await until("detail snapshot submitted", () => requests.slice(beforeDetail).some((request) => {
        const text = userText(request);
        return request.stream !== false && text.includes("Check the child's report")
            && text.includes(DESCRIPTION) && text.includes(CHILD_REPLY);
    }), 45_000);
    await until("detail turn settled", async () => await send.getAttribute("data-mode") === "send", 45_000);
    console.log("pane context subagents e2e passed");
} catch (error) {
    failed = true;
    console.error(error);
    if (page !== undefined) console.error("Page:", (await page.locator("body").innerText().catch(() => "unavailable")).slice(0, 5000));
} finally {
    try {
        await trial.cleanup();
    } finally {
        provider.closeAllConnections();
        if (provider.listening) await new Promise((resolve, reject) => provider.close((error) => error ? reject(error) : resolve()));
    }
}
if (failed) process.exitCode = 1;
