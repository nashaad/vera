import { createServer } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configureFauxHome, streamChunk, until } from "./faux-home.mjs";
import { MODIFIER, press, startTrial, waitForServedPages } from "./trial.mjs";
import { chooseAddRow } from "./add-menu.mjs";

const writes = [];
const prompts = [];
const provider = createServer((request, response) => {
    if (request.method === "GET" && request.url.endsWith("/models")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: [{ id: "crow-0" }] }));
        return;
    }
    let raw = "";
    request.on("data", (chunk) => { raw += chunk; });
    request.on("end", () => {
        const body = JSON.parse(raw);
        const messages = body.messages ?? [];
        if (body.stream === false) {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify({ id: "title", model: body.model, choices: [{ index: 0, message: { role: "assistant", content: "Map notes" }, finish_reason: "stop" }] }));
            return;
        }
        const index = messages.findLastIndex((message) => message.role === "user");
        const text = JSON.stringify(messages[index]?.content ?? "");
        const results = messages.slice(index + 1).filter((message) => message.role === "tool");
        prompts.push(text);
        response.writeHead(200, { "content-type": "text/event-stream" });
        if (text.includes("WRITE map") && results.length === 0) {
            writes.push("map");
            const input = { name: "map", markdown: "# Map notes\n\nA small cedar map.\n" };
            const call = { index: 0, id: "write-map", type: "function", function: { name: "artifact_write", arguments: JSON.stringify(input) } };
            response.write(streamChunk(body.model, { role: "assistant", tool_calls: [call] }, "tool_calls"));
        } else {
            response.write(streamChunk(body.model, { role: "assistant", content: "Ready to continue." }, "stop"));
        }
        response.end("data: [DONE]\n\n");
    });
});
const site = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end("<title>Cedar reference</title><main>Example source</main>");
});
const trial = startTrial();
let page;
let failed = false;
const check = (value, message) => { if (!value) throw new Error(message); };

try {
    await Promise.all([
        new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve)),
        new Promise((resolve) => site.listen(0, "127.0.0.1", resolve)),
    ]);
    configureFauxHome(trial.home, provider.address().port);
    const folder = join(trial.home, "..", "nest");
    mkdirSync(folder, { recursive: true });
    const file = join(folder, "crow-report.txt");
    writeFileSync(file, "A crow report.\n");
    const app = await trial.launch();
    const safety = await app.evaluate(({ BrowserWindow, app }) => ({
        dockVisible: process.platform === "darwin" ? app.dock.isVisible() : false,
        windows: BrowserWindow.getAllWindows().map((window) => ({ opacity: window.getOpacity(), focusable: window.isFocusable() })),
    }));
    check(!safety.dockVisible && safety.windows.every((window) => window.opacity === 0 && !window.focusable), `Trial is not hidden: ${JSON.stringify(safety)}`);
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, folder);
    page = await app.firstWindow();
    await page.waitForSelector('.app[data-sessions="0"]', { timeout: 45_000 });
    await trial.waitForHost();
    await waitForServedPages(page, app);
    await page.getByRole("button", { name: /No folder/ }).click();
    await page.getByRole("menuitem", { name: /Open folder/ }).click();
    await page.locator('.context-chips .chip-label:text-is("nest")').waitFor();
    await press(app, "B", [MODIFIER, "alt"]);
    const pane = page.locator('[data-location="rightPane"]');
    const filesTile = pane.locator('[data-pane-tile="core.files"]');
    await filesTile.waitFor();
    check(await pane.locator("button.pane-context-action").count() === 0, "Empty pane has an Add to context button.");
    await filesTile.click();
    await page.locator('.vera-file-tree').getByRole("treeitem", { name: /crow-report\.txt/ }).click();
    await page.locator('.files-code [data-line]', { hasText: "A crow report." }).waitFor();
    const add = pane.getByRole("button", { name: "Add to context" });
    await until("file context available", async () => await add.isEnabled());
    await add.click();
    await page.waitForSelector('.chip-file:has-text("crow-report.txt")');
    check(prompts.length === 0, "Adding file context sent a prompt.");
    await page.getByRole("button", { name: "Remove crow-report.txt" }).click();
    await add.click();
    await page.waitForSelector('.chip-file:has-text("crow-report.txt")');
    await page.locator('[data-pane-launcher]').click();
    await page.locator('[data-pane-option="core.browser"]').click();
    const address = pane.getByRole("textbox", { name: "Address" });
    const url = `http://127.0.0.1:${site.address().port}/reference?kind=map#cedar`;
    await address.fill(url);
    await address.press("Enter");
    await until("browser address committed", async () => (await address.inputValue()).includes("kind=map#cedar"));

    const input = () => page.locator(".composer-input:visible").first();
    await input().fill("Please WRITE map");
    await page.locator('button[data-page="library"]').click();
    await page.locator('[data-library-page="/x/vera.artifacts/artifacts"]').click();
    await page.locator('.live-content-layer [data-placement="rightPane"] iframe.browser-frame').waitFor({ timeout: 15_000 });
    await until("browser context available", async () => await add.isEnabled());
    await add.click();
    await page.locator('main[data-page="home"]').waitFor();
    await page.getByRole("button", { name: "Remove Browser URL" }).waitFor();
    await page.getByRole("button", { name: "Remove Browser URL" }).click();
    check(await page.getByRole("button", { name: "Remove Browser URL" }).count() === 0, "The browser context chip was not removed.");
    await add.click();
    await page.getByRole("button", { name: "Remove Browser URL" }).waitFor();
    check(await input().inputValue() === "Please WRITE map", "The New Chat draft was not preserved.");
    check(prompts.length === 0, "Adding browser context sent a prompt.");
    await input().press("Enter");
    const artifactTab = page.locator('[data-switcher="rightPane"] [data-tab][data-container="page:/x/vera.artifacts/artifacts"]').first();
    await artifactTab.waitFor({ timeout: 45_000 });
    await page.locator('.assistant-text', { hasText: 'Ready to continue.' }).last().waitFor({ timeout: 45_000 });
    await until("turn settled", async () => await page.locator('.send-button:visible').getAttribute("data-mode") === "send");
    check(writes.length >= 1, "The trial did not write an artifact.");
    check(prompts.some((prompt) => prompt.includes(url) && prompt.includes("crow-report.txt")), "The submitted prompt did not contain the browser URL and file reference.");
    const before = prompts.length;

    await artifactTab.click();
    const frameLocator = pane.locator('iframe[title="Artifacts"]:visible').first();
    await frameLocator.waitFor({ timeout: 15_000 });
    const frame = await (await frameLocator.elementHandle()).contentFrame();
    await frame.getByText("A small cedar map.").waitFor({ timeout: 30_000 });
    await until("artifact context available", async () => await add.isEnabled(), 20_000);
    await add.click();
    await until("artifact context attached", async () => (await page.locator(".context-chips.attached:visible").innerText()).toLowerCase().includes("map"));
    check(prompts.length === before, "Adding artifact context sent a prompt.");

    await input().fill("Already typed");
    await frame.evaluate(() => {
        window.addEventListener("message", (event) => {
            if (event.origin === "file://" && event.data?.channel === "vera-pane-context-v1" && event.data.kind === "hello") window.__contextTrialToken = event.data.token;
        });
        window.parent.postMessage({ channel: "vera-pane-context-v1", kind: "available" }, "file://");
    });
    await until("desktop handshake", async () => await frame.evaluate(() => typeof window.__contextTrialToken === "string"), 15_000);
    await frame.evaluate(() => window.parent.postMessage({ channel: "vera-pane-context-v1", kind: "draft", token: window.__contextTrialToken, text: "Develop the map" }, "file://"));
    await until("draft appended", async () => (await input().inputValue()).includes("Already typed\nDevelop the map"), 15_000);
    await pane.locator('[role="tab"][data-container="core.browser"]').first().click();
    await frame.evaluate(() => window.parent.postMessage({ channel: "vera-pane-context-v1", kind: "draft", token: window.__contextTrialToken, text: "Hidden page draft" }, "file://"));
    await page.waitForTimeout(400);
    check(!(await input().inputValue()).includes("Hidden page draft"), "A hidden frame changed the composer.");
    check(prompts.length === before, "Offering a draft sent a prompt.");

    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, file);
    await chooseAddRow(page, /^Add files or photos/);
    await page.waitForSelector('.chip-file:has-text("crow-report.txt")');
    await page.getByRole("button", { name: "Remove crow-report.txt" }).click();
    check(await page.locator('.chip-file:has-text("crow-report.txt")').count() === 0, "The file chip was not removed.");
    await chooseAddRow(page, /^Add files or photos/);
    await page.waitForSelector('.chip-file:has-text("crow-report.txt")');
    check(prompts.length === before, "Attaching a file sent a prompt.");
    await input().press("Enter");
    await until("artifact and file submitted", () => prompts.slice(before).some((prompt) => prompt.includes("A small cedar map.") && prompt.includes("crow-report.txt") && prompt.includes("Develop the map")), 45_000);
    await until("second turn settled", async () => await page.locator('.send-button:visible').getAttribute("data-mode") === "send", 45_000);

    await press(app, "K", [MODIFIER]);
    await page.locator('input[aria-label="Command palette"]').fill("Usage");
    await page.locator('[data-command="page.usage"]').click();
    await pane.locator('iframe[title="Usage"]:visible').waitFor();
    await until("usage context available", async () => await add.isEnabled());
    const beforeUsage = prompts.length;
    await add.click();
    await page.getByRole("button", { name: "Remove shown usage" }).waitFor();
    check(prompts.length === beforeUsage, "Adding usage context sent a prompt.");
    await input().fill("Usage snapshot check");
    await input().press("Enter");
    await until("usage context submitted", async () => prompts.some((prompt) => prompt.includes("Usage snapshot check") && prompt.includes("shown usage:") && prompt.includes("Today")), 45_000);
    console.log(JSON.stringify({ result: "passed", checks: ["hidden trial", "file pane attachment", "browser URL and chip removal", "new chat draft preserved", "no automatic send", "artifact snapshot submitted", "draft append", "hidden frame rejected", "usage snapshot submitted", "file picker and removal"], streamedRequests: prompts.length }));
} catch (error) {
    failed = true;
    console.error(error);
    if (page !== undefined) {
        console.error("Pane:", await page.locator('[data-location="rightPane"]').first().innerText().catch(() => "unavailable"));
        console.error("Body:", (await page.locator("body").innerText().catch(() => "unavailable")).slice(0, 5000));
    }
} finally {
    await trial.cleanup();
    await Promise.all([
        new Promise((resolve) => provider.close(resolve)),
        new Promise((resolve) => site.close(resolve)),
    ]);
}
if (failed) process.exitCode = 1;
