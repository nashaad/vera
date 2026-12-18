// Enter in the Discover "Use in this chat" confirmation: it opens focused on Use in this chat, Not now
// keeps the model, and one Enter switches the chat's model. The model is read from the chat's model pill.

import { createServer } from "node:http";

import { configureFauxHome, streamChunk, until } from "./faux-home.mjs";
import { startTrial } from "./trial.mjs";

const RAVEN = {
    id: "crow-1",
    label: "Raven",
    context_window: 32000,
    tool_support: true,
    levels: [],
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
    request.on("end", () => {
        const body = JSON.parse(raw);
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(streamChunk(body.model, { content: "Ravens keep the ledger." }));
        response.write(streamChunk(body.model, {}, "stop"));
        response.end("data: [DONE]\n\n");
    });
});

const trial = startTrial();
let failed = false;
let page;
let hostPid;
const focusOwner = () => page.evaluate(() => {
    const element = document.activeElement;
    return element === null ? "nothing" : `${element.tagName.toLowerCase()} "${element.textContent?.trim().slice(0, 40)}" (${element.getAttribute("aria-label") ?? element.className})`;
});
const report = (label, text) => console.log(`sheet enter discover e2e: ${label}: ${text}`);

try {
    await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
    configureFauxHome(trial.home, provider.address().port, "auto", [RAVEN]);
    trial.writeFlags({ discover: "on" });
    const app = await trial.launch();
    page = await app.firstWindow();
    await page.waitForSelector(".app", { timeout: 45_000 });
    hostPid = await trial.waitForHost();

    await page.locator(".composer-input").fill("Count the ravens");
    await page.keyboard.press("Enter");
    await page.getByText("Ravens keep the ledger.").first().waitFor({ timeout: 30_000 });
    const modelPill = page.locator(".model-pill:not([disabled])").last();
    await until("the first model", async () => /crow/i.test(await modelPill.innerText()));

    await modelPill.click();
    await page.locator(".model-menu-footer", { hasText: "Discover models" }).click();
    const frameElement = page.locator('iframe[title="Discover"]');
    await frameElement.waitFor({ timeout: 45_000 });
    const frame = await (await frameElement.elementHandle()).contentFrame();
    const confirmation = page.getByRole("dialog", { name: "Confirm model switch" });
    const ask = async () => {
        await frame.evaluate(() => parent.postMessage({ channel: "vera-discover-v1", type: "add-to-chat", model: "crow-1" }, "*"));
        await confirmation.waitFor({ timeout: 10_000 });
    };

    await ask();
    const opened = await focusOwner();
    report("model switch", `focus on open is ${opened}`);
    await confirmation.getByRole("button", { name: "Not now" }).click();
    await confirmation.waitFor({ state: "detached", timeout: 10_000 });
    await page.keyboard.press("Enter");
    await page.waitForTimeout(1000);
    if (!/crow/i.test(await modelPill.innerText()) || /raven/i.test(await modelPill.innerText())) throw new Error("The model changed after Not now");

    await ask();
    await page.keyboard.press("Enter");
    await until("the chat to use Raven", async () => /raven/i.test(await modelPill.innerText()));
    report("model switch", `one Enter switched the model; pill reads ${JSON.stringify(await modelPill.innerText())}`);
    console.log("sheet enter discover e2e passed");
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
            console.log(`sheet enter discover e2e: trial host ${hostPid} exited`);
        }
    }
}
process.exit(failed ? 1 : 0);
