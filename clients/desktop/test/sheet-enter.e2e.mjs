// Enter confirms the sheet that just opened, whichever control opened it: a sidebar row menu
// or a message action button.

import { createServer } from "node:http";

import { configureFauxHome, streamChunk, until } from "./faux-home.mjs";
import { MODIFIER, press, startTrial } from "./trial.mjs";

const REPLY = "The crow has counted the doubloons.";
const PROMPT = "Count the doubloons";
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
            response.end(JSON.stringify({ id: "reply", model: body.model, choices: [{ index: 0, message: { role: "assistant", content: REPLY }, finish_reason: "stop" }], usage }));
            return;
        }
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(streamChunk(body.model, { content: REPLY }));
        response.write(`data: ${JSON.stringify({ id: "reply", object: "chat.completion.chunk", model: body.model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage })}\n\n`);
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
    const app = await trial.launch();
    page = await app.firstWindow();
    await page.waitForSelector('.app[data-sessions="0"]', { timeout: 45_000 });
    hostPid = await trial.waitForHost();

    const homeComposer = page.locator(".home-composer .composer-input");
    await homeComposer.fill(PROMPT);
    await homeComposer.press("Enter");
    await page.getByText(REPLY, { exact: true }).waitFor({ timeout: 30_000 });
    const input = page.locator('.composer-input[placeholder="Reply to Vera, or type / for commands"]');
    await input.waitFor({ timeout: 15_000 });
    const sessionId = await page.locator(".transcript-scroll").getAttribute("data-session");
    const focusOwner = () => page.evaluate(() => document.activeElement?.textContent?.trim().slice(0, 40));

    const settle = () => page.waitForTimeout(400);

    // A message action button opens the rewind confirmation. Escape cancels it, Enter confirms it.
    const message = page.locator(".session-page:not([hidden]) .user-message").filter({ hasText: PROMPT });
    const rewind = page.getByRole("dialog", { name: "Rewind to this message?" });
    await message.getByRole("button", { name: "Rewind to here" }).click();
    await rewind.waitFor({ timeout: 15_000 });
    console.log(`sheet enter e2e: rewind sheet opened, focus is on "${await focusOwner()}"`);
    await page.keyboard.press("Escape");
    await rewind.waitFor({ state: "detached", timeout: 10_000 });
    if ((await input.inputValue()).includes(PROMPT)) throw new Error("Escape rewound the chat");
    await message.getByRole("button", { name: "Rewind to here" }).click();
    await rewind.waitFor({ timeout: 15_000 });
    await page.keyboard.press("Enter");
    await until("rewind draft", async () => (await input.inputValue()).includes(PROMPT), 30_000);
    await rewind.waitFor({ state: "detached", timeout: 10_000 });
    console.log("sheet enter e2e: Escape cancelled and Enter confirmed the rewind");

    // A row menu driven from the keyboard: the Enter that picks Delete must not also confirm it.
    const item = page.locator(`.session-item:has(.session-row[data-session="${sessionId}"])`);
    const deleteTitle = page.locator(".session-sheet-title");
    const openDeleteFromKeyboard = async () => {
        await item.hover();
        await item.locator(".session-more").focus();
        await page.keyboard.press("Enter");
        const menu = page.getByRole("menu");
        await menu.waitFor({ timeout: 10_000 });
        for (let step = 0; step < 12; step += 1) {
            const name = await page.evaluate(() => document.querySelector('[role="menu"] [data-focused="true"]')?.textContent?.trim() ?? "");
            if (name === "Delete Session…") break;
            await page.keyboard.press("ArrowDown");
        }
        await page.keyboard.press("Enter");
        await deleteTitle.waitFor({ timeout: 10_000 });
        await settle();
        if (await deleteTitle.count() !== 1) throw new Error("The Enter that picked Delete also confirmed it");
    };
    await openDeleteFromKeyboard();
    console.log(`sheet enter e2e: keyboard-opened delete sheet is still open, focus is on "${await focusOwner()}"`);
    await page.keyboard.press("Escape");
    await deleteTitle.waitFor({ state: "detached", timeout: 10_000 });
    if (await page.locator(`.session-row[data-session="${sessionId}"]`).count() !== 1) throw new Error("Escape deleted the chat");
    await openDeleteFromKeyboard();
    await page.keyboard.press("Enter");
    await page.waitForSelector(`.session-row[data-session="${sessionId}"]`, { state: "detached", timeout: 20_000 });
    console.log("sheet enter e2e: Escape cancelled and a second Enter confirmed the keyboard-opened delete");

    // The config file's unsaved-changes prompt: Save and close is focused, Keep editing returns to the editor.
    await press(app, "K", [MODIFIER]);
    await page.locator('input[aria-label="Command palette"]').fill("Edit config.json");
    await page.locator('[data-command="help.editConfigFile"]').click();
    const configEditor = page.locator(".config-file-editor .cm-content");
    await configEditor.waitFor({ timeout: 20_000 });
    await until("the config editor to take focus", async () => await configEditor.evaluate((node) => node === document.activeElement));
    await page.keyboard.type("x");
    const discardPrompt = page.locator("[data-overlay='config-file-discard']");
    await page.keyboard.press("Escape");
    await discardPrompt.waitFor({ timeout: 10_000 });
    const configPromptFocus = await focusOwner();
    console.log(`sheet enter e2e: config prompt opened, focus is on "${configPromptFocus}"`);
    if (configPromptFocus !== "Save and close") throw new Error(`Expected focus on Save and close, found "${configPromptFocus}"`);
    await page.keyboard.press("Escape");
    await discardPrompt.waitFor({ state: "detached", timeout: 10_000 });
    await until("Escape to return focus to the editor", async () => await configEditor.evaluate((node) => node.contains(document.activeElement)));
    await page.keyboard.type("y");
    if (!(await configEditor.innerText()).includes("xy")) throw new Error("Typing did not continue in the editor after Escape");
    await page.keyboard.press("Escape");
    await discardPrompt.waitFor({ timeout: 10_000 });
    await page.getByRole("button", { name: "Keep editing", exact: true }).click();
    await until("Keep editing to return focus to the editor", async () => await configEditor.evaluate((node) => node.contains(document.activeElement)));
    await page.keyboard.press("Escape");
    await discardPrompt.waitFor({ timeout: 10_000 });
    await page.keyboard.press("Enter");
    await discardPrompt.waitFor({ state: "detached", timeout: 20_000 });
    console.log("sheet enter e2e: Enter ran Save and close on the config prompt");
    if (await configEditor.count() !== 0) {
        await page.keyboard.press("Escape");
        await page.getByRole("button", { name: "Discard", exact: true }).click();
    }

    // The settings provider row menu opens the Forget confirmation. Cancel cancels it, Enter confirms it.
    await press(app, ",", [MODIFIER]);
    const settings = page.locator(".settings-col");
    const railSearch = page.locator(".settings-rail").getByLabel("Search settings");
    await railSearch.fill("Providers");
    await railSearch.press("ArrowDown");
    await railSearch.press("Enter");
    const provider0 = settings.getByRole("group", { name: "faux-0" });
    await provider0.waitFor({ timeout: 30_000 });
    const forget = async () => {
        await provider0.getByRole("button", { name: "More actions for faux-0" }).click();
        await page.getByRole("menuitem", { name: "Forget", exact: true }).click();
        await provider0.getByRole("button", { name: "Forget", exact: true }).waitFor({ timeout: 10_000 });
    };
    await forget();
    console.log(`sheet enter e2e: forget confirmation opened, focus is on "${await focusOwner()}"`);
    await provider0.getByRole("button", { name: "Cancel", exact: true }).click();
    if (await provider0.getByRole("button", { name: "Forget", exact: true }).count() !== 0) throw new Error("Cancel did not close the Forget confirmation");
    await forget();
    await page.keyboard.press("Enter");
    // The faux provider is declared in the config, so the host refuses to forget it; the refusal shows the action ran.
    await provider0.getByRole("alert").waitFor({ timeout: 20_000 });
    console.log("sheet enter e2e: Enter confirmed Forget");

    console.log("sheet enter e2e passed");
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
            console.log(`sheet enter e2e: trial host ${hostPid} exited`);
        }
    }
}
process.exit(failed ? 1 : 0);
