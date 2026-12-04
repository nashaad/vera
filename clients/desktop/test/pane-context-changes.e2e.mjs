import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

import { configureFauxHome, streamChunk, until } from "./faux-home.mjs";
import { MODIFIER, press, startTrial } from "./trial.mjs";

const NEW_LINE = "The pirate crow found a feathered compass.";
const requests = [];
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
        requests.push({ stream: body.stream, messages: body.messages ?? [] });
        if (body.stream === false) {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify({
                id: "reply", model: body.model,
                choices: [{ index: 0, message: { role: "assistant", content: "Crow notes" }, finish_reason: "stop" }],
                usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
            }));
            return;
        }
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(streamChunk(body.model, { role: "assistant", content: "The crow is ready." }, "stop"));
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
    const folder = join(trial.trialRoot, "work");
    execFileSync("git", ["clone", "--shared", "--no-checkout", trial.root, folder]);
    execFileSync("git", ["sparse-checkout", "init", "--no-cone"], { cwd: folder });
    execFileSync("git", ["sparse-checkout", "set", "--no-cone", "/README.md"], { cwd: folder });
    execFileSync("git", ["read-tree", "-mu", "HEAD"], { cwd: folder });
    appendFileSync(join(folder, "README.md"), `\n${NEW_LINE}\n`);
    const diff = execFileSync("git", ["diff", "--", "README.md"], { cwd: folder, encoding: "utf8" });
    check(diff.includes(`+${NEW_LINE}`), "The trial README diff does not contain the new line.");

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
    await input.fill("The crow is ready to inspect changes.");
    await input.press("Enter");
    await page.waitForSelector('[data-session][data-phase="attached"]', { timeout: 45_000 });
    await page.locator(".assistant-text", { hasText: "The crow is ready." }).last().waitFor({ timeout: 45_000 });
    await until("initial turn settled", async () => await send.getAttribute("data-mode") === "send", 45_000);

    await press(app, "B", [MODIFIER, "alt"]);
    await page.locator("[data-pane-launcher]").click();
    await page.locator('[data-pane-option="core.changes"]').click();
    const pane = page.locator('[data-location="rightPane"]');
    await pane.getByRole("button", { name: "Uncommitted" }).click();
    await pane.locator(".changes-file-header", { hasText: "README.md" }).waitFor({ timeout: 45_000 });
    await until("new line rendered in Changes diff", async () => await pane.locator(".changes-diffs diffs-container").evaluateAll((containers, line) => containers.some((container) => {
        return [...(container.shadowRoot?.querySelectorAll("[data-line]") ?? [])].some((row) => row.textContent?.includes(line));
    }), NEW_LINE), 45_000);

    const add = pane.getByRole("button", { name: "Add to context" });
    await until("Changes context available", async () => await add.isEnabled());
    await input.fill("Check CHANGES SNAPSHOT");
    const before = requests.length;
    await add.click();
    await page.locator("main").getByRole("button", { name: /Remove Changes: uncommitted/ }).waitFor();
    await page.waitForTimeout(750);
    check(requests.length === before, "Adding Changes context sent a provider request.");
    check(await input.inputValue() === "Check CHANGES SNAPSHOT", "Adding Changes context changed the main draft.");
    await input.press("Enter");
    await until("Changes snapshot submitted", () => requests.slice(before).some((request) => {
        const text = userText(request);
        return request.stream !== false && text.includes("Check CHANGES SNAPSHOT")
            && text.includes("Changes: uncommitted") && text.includes("README.md") && text.includes(`+${NEW_LINE}`);
    }), 45_000);
    await until("Changes turn settled", async () => await send.getAttribute("data-mode") === "send", 45_000);
    console.log("pane context Changes e2e passed");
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
