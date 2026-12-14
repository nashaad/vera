// Model picker keys and the Discover flag, in a real window. Run with: node clients/desktop/test/model-keys.e2e.mjs
// Number keys must pick Recent rows after focus has left the search box, and Discover's footer row
// must follow its flag.

import { mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

import { configureFauxHome, streamChunk, until } from "./faux-home.mjs";
import { press, startTrial } from "./trial.mjs";

const REPLY = "Ravens keep the ledger.";
const RAVEN = {
    id: "crow-1",
    label: "Raven",
    context_window: 32000,
    tool_support: true,
    levels: [{ id: "low", label: "Low" }, { id: "high", label: "High" }],
    default_level: "high",
    pricing: { input: 2, output: 8 },
};

const provider = createServer((request, response) => {
    if (request.method === "GET" && request.url.endsWith("/models")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: [{ id: "crow-0" }, { id: "crow-1" }] }));
        return;
    }
    let raw = "";
    request.on("data", (part) => { raw += part; });
    request.on("end", async () => {
        const body = JSON.parse(raw);
        response.writeHead(200, { "content-type": "text/event-stream" });
        for (const part of REPLY.split(/(?= )/)) {
            response.write(streamChunk(body.model, { content: part }));
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
        response.write(`data: ${JSON.stringify({ id: "reply", object: "chat.completion.chunk", model: body.model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
        response.end("data: [DONE]\n\n");
    });
});

const USER = ":is(.user-turn, .user-bubble)";

async function openPicker(modelPill, page) {
    await modelPill.click();
    await page.waitForSelector(".model-menu");
}

// The numbered rows are Recent; their hint says which key picks them.
async function recentDigit(page, name) {
    const rows = await page.locator(".model-row").evaluateAll((listed) => listed.map((row) => ({
        text: row.innerText,
        hint: row.querySelector(".model-hint")?.textContent ?? "",
    })));
    const row = rows.find((candidate) => candidate.text.includes(name) && /^[1-4]$/.test(candidate.hint));
    if (row === undefined) throw new Error(`No numbered Recent row names ${name}: ${JSON.stringify(rows)}`);
    return row.hint;
}

async function assertMenuClosed(page) {
    await page.waitForSelector(".model-menu", { state: "detached", timeout: 5_000 });
}

const trial = startTrial();
let failed = false;
let page;

try {
    await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
    configureFauxHome(trial.home, provider.address().port, "auto", [RAVEN]);
    // Discover on: the footer row exists.
    trial.writeFlags({ discover: "on" });
    const folder = join(trial.home, "..", "work");
    mkdirSync(folder, { recursive: true });

    const app = await trial.launch();
    await app.evaluate(({ dialog }, chosen) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
    }, folder);
    page = await app.firstWindow();
    await page.waitForSelector(".app", { timeout: 45_000 });
    await trial.waitForHost();

    const modelPill = page.locator(".model-pill:not([disabled])").last();
    await until("the model pill", async () => /crow/i.test(await modelPill.innerText()));
    await openPicker(modelPill, page);
    if (await page.locator(".model-menu-footer", { hasText: "Discover models" }).count() !== 1) {
        throw new Error("Discover models is missing from the footer while the flag is on.");
    }
    await page.keyboard.press("Escape");
    await assertMenuClosed(page);

    // Discover off: the footer row is gone and More models stays.
    trial.writeFlags({ discover: "off" });
    await page.reload();
    await page.waitForSelector(".app", { timeout: 45_000 });
    await trial.waitForHost();
    await until("the model pill after reload", async () => /crow/i.test(await modelPill.innerText()));
    await openPicker(modelPill, page);
    if (await page.locator(".model-menu-footer", { hasText: "Discover models" }).count() !== 0) {
        throw new Error("Discover models is still in the footer while the flag is off.");
    }
    if (await page.locator(".model-menu-footer", { hasText: "More models" }).count() !== 1) {
        throw new Error("More models left the footer with Discover.");
    }
    await page.keyboard.press("Escape");
    await assertMenuClosed(page);

    // One real session with two models in its history.
    await page.getByRole("button", { name: /No folder/ }).click();
    await page.getByRole("menuitem", { name: /Open folder/ }).click();
    await page.waitForSelector(".context-chips .chip-label:text-is(\"work\")");

    await openPicker(modelPill, page);
    await page.locator(".model-search input").fill("raven");
    const ravenRow = page.locator(".model-row", { hasText: "Raven" });
    await ravenRow.locator(".model-star").click();
    await ravenRow.locator(".model-item").click();
    await until("Raven on the pill", async () => (await modelPill.innerText()).includes("Raven"));

    const newChatInput = page.locator(".composer-input");
    await newChatInput.fill("Hello raven");
    await newChatInput.press("Enter");
    await page.waitForSelector("[data-session][data-phase=\"attached\"]", { timeout: 45_000 });
    await page.waitForSelector(`${USER}:text-is("Hello raven")`, { timeout: 30_000 });
    await page.waitForSelector(`text=${REPLY}`, { timeout: 30_000 });

    const send = page.locator(".send-button").first();
    const input = page.getByPlaceholder("Reply to Vera");
    await until("an idle session", async () => (await send.getAttribute("data-mode")) === "send");
    await openPicker(modelPill, page);
    await page.locator(".model-search input").fill("crow");
    await page.locator(".model-row", { hasText: "Crow" }).locator(".model-item").click();
    await until("Crow on the pill", async () => /crow/i.test(await modelPill.innerText()));
    await input.fill("Back to crow");
    await input.press("Enter");
    await page.waitForSelector(`${USER}:text-is("Back to crow")`, { timeout: 30_000 });
    await until("an idle session", async () => (await send.getAttribute("data-mode")) === "send");

    // Recent holds Crow and Raven. A real window key picks Raven after a click took focus out of
    // the menu; the search box then picks Crow with focus inside it.
    await openPicker(modelPill, page);
    const ravenKey = await recentDigit(page, "Raven");
    await page.locator(".model-label", { hasText: "Recent" }).click();
    const focusLeft = await page.evaluate(() => document.activeElement !== null && document.querySelector(".model-menu")?.contains(document.activeElement) === false);
    if (!focusLeft) throw new Error("The click on Recent left focus in the menu; the test needs it outside.");
    await press(app, ravenKey);
    await until("Raven on the pill", async () => (await modelPill.innerText()).includes("Raven"));
    await assertMenuClosed(page);

    await openPicker(modelPill, page);
    const crowKey = await recentDigit(page, "Crow");
    await page.locator(".model-search input").focus();
    await press(app, crowKey);
    await until("Crow on the pill", async () => /crow/i.test(await modelPill.innerText()));
    await assertMenuClosed(page);

    console.log("model keys e2e passed");
} catch (error) {
    failed = true;
    console.error(error);
    if (page !== undefined) console.error("Page text:", await page.locator(".app").first().innerText().catch(() => "unreadable"));
} finally {
    await trial.cleanup();
    provider.closeAllConnections();
    await new Promise((resolve) => provider.close(resolve));
}
process.exit(failed ? 1 : 0);
