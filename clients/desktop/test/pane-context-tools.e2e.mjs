import { mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

import { configureFauxHome, streamChunk, until } from "./faux-home.mjs";
import { MODIFIER, press, startTrial } from "./trial.mjs";

const PLAN = "# Crow plan\n\n- [x] Write the nest\n- [ ] Line the nest\n";
const BUILT = "The nest is built.";
const requests = [];
let calls = 0;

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
            response.end(JSON.stringify({
                id: "reply", model: body.model,
                choices: [{ index: 0, message: { role: "assistant", content: "Crow notes" }, finish_reason: "stop" }],
                usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
            }));
            return;
        }
        const lastUser = messages.findLastIndex((message) => message.role === "user");
        const text = JSON.stringify(messages[lastUser]?.content ?? "");
        const results = messages.slice(lastUser + 1).filter((message) => message.role === "tool").length;
        const scratch = /scratch directory: ([^\\\s"]+)/.exec(raw)?.[1];
        let step;
        if (text.includes("BUILD NEST")) {
            if (results === 0) step = { name: "write", input: { path: join(scratch ?? "missing-scratch", "plan.md"), content: PLAN } };
            if (results === 1) step = { name: "write", input: { path: "nest.txt", content: "twigs\nmud\n" } };
            if (results === 2) step = { name: "edit", input: { path: "nest.txt", edits: [{ old_string: "twigs", new_string: "feathers" }] } };
        }
        response.writeHead(200, { "content-type": "text/event-stream" });
        if (step === undefined) {
            response.write(streamChunk(body.model, { role: "assistant", content: text.includes("BUILD NEST") ? BUILT : "The crow is ready." }, "stop"));
        } else {
            calls += 1;
            const call = { index: 0, id: `call-${calls}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.input) } };
            response.write(streamChunk(body.model, { role: "assistant", tool_calls: [call] }, "tool_calls"));
        }
        response.end("data: [DONE]\n\n");
    });
});

const trial = startTrial();
trial.writeFlags({ output: "on" });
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

    const input = page.locator(".composer-input:visible").first();
    const send = page.locator(".send-button:visible").first();
    await input.fill("BUILD NEST: write a scratch checklist, create the nest file and edit it.");
    await input.press("Enter");
    await page.waitForSelector('[data-session][data-phase="attached"]', { timeout: 45_000 });
    await page.locator(".assistant-text", { hasText: BUILT }).last().waitFor({ timeout: 45_000 });
    await until("build turn settled", async () => await send.getAttribute("data-mode") === "send", 45_000);
    check(readFileSync(join(folder, "nest.txt"), "utf8") === "feathers\nmud\n", "The nest edit did not land.");
    await press(app, "B", [MODIFIER, "alt"]);

    const openPane = async (title) => {
        await page.locator("[data-pane-launcher]").click();
        await page.locator(`[data-pane-option] .pane-launcher-title:text-is("${title}")`).click();
        await page.locator(`.switcher-item[aria-label="${title}"]`).waitFor({ timeout: 10_000 });
    };
    const pane = page.locator('[data-location="rightPane"]');
    const add = pane.getByRole("button", { name: "Add to context" });
    await openPane("Plan");
    await pane.locator(".plan-title", { hasText: "Crow plan" }).waitFor({ timeout: 15_000 });
    await pane.getByText("Write the nest", { exact: true }).waitFor();
    await pane.getByText("Line the nest", { exact: true }).waitFor();
    await until("Plan context available", async () => await add.isEnabled());
    await input.fill("Check PLAN SNAPSHOT");
    const beforePlan = requests.length;
    await add.click();
    await page.getByRole("button", { name: "Remove Plan", exact: true }).waitFor();
    await page.waitForTimeout(750);
    check(requests.length === beforePlan, "Adding Plan context sent a provider request.");
    check(await input.inputValue() === "Check PLAN SNAPSHOT", "Adding Plan changed the draft.");
    await input.press("Enter");
    await until("Plan snapshot submitted", () => requests.slice(beforePlan).some((request) => {
        const text = userText(request);
        return request.stream !== false && text.includes("Check PLAN SNAPSHOT") && text.includes("Crow plan")
            && text.includes("1 of 2 done") && text.includes("[x] Write the nest") && text.includes("[ ] Line the nest");
    }), 45_000);
    await until("Plan turn settled", async () => await send.getAttribute("data-mode") === "send", 45_000);

    await openPane("Review");
    await pane.getByRole("button", { name: "Whole session" }).click();
    await until("Review showing both edits", async () => await pane.locator(".review diffs-container").evaluateAll((containers) => {
        const text = containers.map((container) => container.shadowRoot?.textContent ?? "").join("\n");
        return text.includes("twigs") && text.includes("feathers") && text.includes("mud");
    }), 30_000);
    await until("Review context available", async () => await add.isEnabled());
    await input.fill("Check REVIEW SNAPSHOT");
    const beforeReview = requests.length;
    await add.click();
    await page.getByRole("button", { name: /Remove Review: loaded session/ }).waitFor();
    await page.waitForTimeout(750);
    check(requests.length === beforeReview, "Adding Review context sent a provider request.");
    check(await input.inputValue() === "Check REVIEW SNAPSHOT", "Adding Review changed the draft.");
    await input.press("Enter");
    await until("Review snapshot submitted", () => requests.slice(beforeReview).some((request) => {
        const text = userText(request);
        return request.stream !== false && text.includes("Check REVIEW SNAPSHOT")
            && text.includes("Review: loaded session") && text.includes("File: nest.txt")
            && text.includes("-twigs") && text.includes("+feathers") && text.includes("mud");
    }), 45_000);
    await until("Review turn settled", async () => await send.getAttribute("data-mode") === "send", 45_000);

    await page.locator("[data-pane-launcher]").click();
    await page.locator('[data-pane-option="core.chat"]').click();
    const chat = pane.locator('.chat-view[data-chat="help"]:visible');
    await chat.locator('[data-session][data-phase="attached"]').waitFor({ timeout: 45_000 });
    await until("empty Chat has no context button", async () => await pane.locator("button.pane-context-action").count() === 0);
    const sideInput = chat.locator(".composer-input");
    await sideInput.fill("A side chat about the crow");
    await sideInput.press("Enter");
    await chat.getByText("The crow is ready.").waitFor({ timeout: 45_000 });
    await until("side chat settled", async () => await chat.locator(".send-button").getAttribute("data-mode") === "send", 45_000);
    await until("Chat context available", async () => await add.isEnabled());
    await input.fill("Main composer draft");
    const beforeChat = requests.filter((request) => request.stream !== false).length;
    await add.click();
    await page.locator("main").getByRole("button", { name: /Remove last \d+ loaded messages? of/ }).waitFor();
    await page.waitForTimeout(500);
    check(requests.filter((request) => request.stream !== false).length === beforeChat, "Adding Chat context sent a provider request.");
    check(await input.inputValue() === "Main composer draft", "Adding Chat context changed the main draft.");
    check(await chat.locator('.context-chips.attached').count() === 0, "Chat context went to the side composer.");
    await input.press("Enter");
    await until("Chat snapshot submitted", () => requests.some((request) => {
        const text = userText(request);
        return request.stream !== false && text.includes("Main composer draft")
            && text.includes("A side chat about the crow") && text.includes("The crow is ready.");
    }), 45_000);
    await until("main chat settled", async () => await send.getAttribute("data-mode") === "send", 45_000);

    await page.locator("[data-pane-launcher]").click();
    await page.locator('[data-pane-option="core.subagents"]').click();
    await pane.getByText("No subagents in this session.").waitFor({ timeout: 15_000 });
    await until("empty Subagents has no context button", async () => await pane.locator("button.pane-context-action").count() === 0);

    await page.locator('[data-view-header="core.sessions"] .view-actions').click();
    await page.getByRole("menuitem", { name: "Move to Right Pane" }).click();
    const sessionView = pane.locator('[data-view="core.sessions"]');
    await sessionView.waitFor();
    await sessionView.locator(".session-name").first().waitFor();
    const shownSession = await sessionView.locator(".session-name").first().innerText();
    await until("Sessions context available", async () => await add.isEnabled());
    await add.click();
    await page.locator("main").getByRole("button", { name: "Remove Sessions" }).waitFor();

    await press(app, "J", [MODIFIER]);
    await page.locator('[data-view-header="core.output"] .view-actions').click();
    await page.getByRole("menuitem", { name: "Move to Sessions (Right Pane)" }).click();
    const output = pane.locator('[data-view="core.output"]');
    await output.locator(".output-text").first().waitFor();
    const shownOutput = await output.locator(".output-text").first().innerText();
    for (let index = 0; index < 3; index += 1) {
        await add.click();
        await until("grouped contexts added", async () => (await page.locator("main").getByRole("button", { name: "Remove Output" }).count()) === index + 1);
    }
    check(await page.locator("main").getByRole("button", { name: "Remove Sessions" }).count() === 4, "The grouped Sessions items did not arrive.");
    const beforeGroup = requests.filter((request) => request.stream !== false).length;
    await add.click();
    await page.waitForTimeout(500);
    check(await page.locator("main").getByRole("button", { name: "Remove Sessions" }).count() === 4, "A full composer accepted part of a group.");
    check(await page.locator("main").getByRole("button", { name: "Remove Output" }).count() === 3, "A full composer accepted part of a group.");
    check(requests.filter((request) => request.stream !== false).length === beforeGroup, "Adding grouped context sent a provider request.");
    await input.fill("Check grouped views");
    await input.press("Enter");
    await until("grouped snapshots submitted", () => requests.some((request) => {
        const text = userText(request);
        return request.stream !== false && text.includes("Check grouped views")
            && text.includes(shownSession) && text.includes(shownOutput);
    }), 45_000);
    await until("grouped turn settled", async () => await send.getAttribute("data-mode") === "send", 45_000);
    console.log("pane context tools, chat, and grouped views e2e passed");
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
