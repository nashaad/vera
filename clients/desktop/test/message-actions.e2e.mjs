import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { configureFauxHome, streamChunk, until } from "./faux-home.mjs";
import { startTrial } from "./trial.mjs";
import { chooseAddRow } from "./add-menu.mjs";

const prompts = ["First crow sails", "Middle crow sails", "Last crow sails"];
const reply = "The crow reaches the reef.";
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const requests = [];
let releaseSlow;
let slowResponse;
const slowGate = new Promise((resolve) => { releaseSlow = resolve; });
const provider = createServer((request, response) => {
    if (request.method === "GET" && request.url.endsWith("/models")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: [{ id: "crow-0" }] }));
        return;
    }
    let raw = "";
    request.on("data", (part) => { raw += part; });
    request.on("end", async () => {
        const body = JSON.parse(raw);
        const user = [...(body.messages ?? [])].reverse().find((message) => message.role === "user");
        const text = JSON.stringify(user?.content ?? "");
        requests.push(text);
        const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
        if (body.stream === false) {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify({ id: "reply", model: body.model, choices: [{ index: 0, message: { role: "assistant", content: reply }, finish_reason: "stop" }], usage }));
            return;
        }
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(streamChunk(body.model, { content: reply }));
        if (text.includes("Hold the crow")) {
            slowResponse = response;
            await slowGate;
        }
        if (response.destroyed) return;
        response.write(`data: ${JSON.stringify({ id: "reply", object: "chat.completion.chunk", model: body.model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage })}\n\n`);
        response.end("data: [DONE]\n\n");
    });
});

const trial = startTrial();
const shots = join(process.cwd(), ".agent-notes", "wb8", "shots");
let page;
let failed = false;
try {
    await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
    configureFauxHome(trial.home, provider.address().port);
    const folder = join(trial.home, "..", "work");
    const image = join(trial.home, "..", "crow.png");
    execFileSync("git", ["clone", "--quiet", "--depth", "1", pathToFileURL(process.cwd()).href, folder]);
    writeFileSync(image, Buffer.from(png, "base64"));
    mkdirSync(shots, { recursive: true });
    const app = await trial.launch();
    await app.evaluate(({ dialog }, paths) => {
        dialog.showOpenDialog = async (first, second) => {
            const options = second ?? first;
            return { canceled: false, filePaths: [options.properties.includes("openDirectory") ? paths.folder : paths.image] };
        };
    }, { folder, image });
    page = await app.firstWindow();
    await page.addInitScript(() => {
        window.turnRenderStats = { enabled: false, commits: 0, matched: 0, renders: 0, ownerRenders: 0 };
        window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
            supportsFiber: true,
            inject: () => 1,
            onCommitFiberUnmount() {},
            onCommitFiberRoot(_renderer, root) {
                const stats = window.turnRenderStats;
                if (!stats.enabled) return;
                stats.commits += 1;
                const pending = [root.current];
                while (pending.length > 0) {
                    const fiber = pending.pop();
                    if (fiber == null) continue;
                    if (fiber.type?.name === "TurnView" && fiber.memoizedProps?.turn?.user?.text === "First crow sails") {
                        stats.matched += 1;
                        if ((fiber.flags & 1) !== 0) stats.renders += 1;
                    }
                    if (fiber.type?.name === "TurnView" && fiber.memoizedProps?.turn?.user?.text === "Middle crow sails" && (fiber.flags & 1) !== 0) {
                        stats.ownerRenders += 1;
                    }
                    if (fiber.child != null) pending.push(fiber.child);
                    if (fiber.sibling != null) pending.push(fiber.sibling);
                }
            },
        };
    });
    await page.reload();
    await page.waitForSelector('.app[data-sessions="0"]', { timeout: 45_000 });
    await trial.waitForHost();
    await page.getByRole("button", { name: /No folder/ }).click();
    await page.getByRole("menuitem", { name: /Open folder/ }).click();
    await page.waitForSelector('.context-chips .chip-label:text-is("work")');
    const input = page.locator(".composer-input:visible");
    const session = () => page.locator('.session-page:not([hidden]) [data-session][data-phase="attached"]').first();
    const row = (text) => page.locator(".session-page:not([hidden]) .user-message").filter({ hasText: text });
    const idle = () => until("turn to finish", async () => await page.locator(".send-button:visible").getAttribute("data-mode") === "send", 45_000);
    const send = async (text) => {
        await input.fill(text);
        await input.press("Enter");
        await row(text).waitFor({ timeout: 45_000 });
        await idle();
        await row(text).getByRole("button", { name: "Fork from here" }).waitFor({ timeout: 45_000 });
    };
    await input.fill(prompts[0]);
    await input.press("Enter");
    await session().waitFor({ timeout: 45_000 });
    await row(prompts[0]).waitFor({ timeout: 45_000 });
    await idle();
    await row(prompts[0]).getByRole("button", { name: "Fork from here" }).waitFor({ timeout: 45_000 });
    await send(prompts[1]);
    await send(prompts[2]);
    const original = await session().getAttribute("data-session");
    if (!original) throw new Error("Original session ID is missing.");
    await row(prompts[1]).screenshot({ path: join(shots, "message-actions-row.png") });
    for (const theme of ["dark", "light"]) {
        await app.evaluate(({ Menu }, name) => {
            const item = Menu.getApplicationMenu().getMenuItemById(`theme.${name}`);
            if (item === null) throw new Error(`No theme menu item for ${name}.`);
            item.click();
        }, theme);
        await until(`${theme} theme applied`, () => page.evaluate((name) => document.documentElement.getAttribute("data-theme") === name, theme));
        const rewind = row(prompts[1]).getByRole("button", { name: "Rewind to here" });
        await rewind.hover();
        const tooltip = rewind.locator(".message-action-tooltip");
        await tooltip.waitFor({ state: "visible" });
        const box = await tooltip.boundingBox();
        const pane = await page.locator(".transcript-scroll").boundingBox();
        if (box === null || pane === null || box.x + box.width > pane.x + pane.width) throw new Error("Tooltip extends beyond the transcript pane.");
        await page.screenshot({ path: join(shots, `message-actions-tooltip-${theme}.png`) });
        await page.mouse.move(0, 0);
        await rewind.focus();
        await page.keyboard.press("Tab");
        const edit = row(prompts[1]).getByRole("button", { name: "Edit", exact: true });
        await edit.locator(".message-action-tooltip").waitFor({ state: "visible" });
        const fork = row(prompts[1]).getByRole("button", { name: "Fork from here" });
        await fork.hover();
        await fork.locator(".message-action-tooltip").waitFor({ state: "visible" });
        await edit.locator(".message-action-tooltip").waitFor({ state: "hidden" });
        if (await page.locator(".message-action-tooltip:visible").count() !== 1) throw new Error("More than one message tooltip is visible.");
        await page.mouse.move(0, 0);
    }

    const returnOriginal = async () => {
        await page.locator(`.session-row[data-session="${original}"]`).click({ timeout: 45_000 });
        await until("original session", async () => await session().getAttribute("data-session") === original, 45_000);
        for (const text of prompts) await row(text).waitFor({ timeout: 45_000 });
    };
    const forkAndRebuild = async (index) => {
        await returnOriginal();
        const chosen = row(prompts[index]);
        const fork = chosen.getByRole("button", { name: "Fork from here" });
        if (!String(await fork.getAttribute("aria-description")).includes("Starts a new session")) throw new Error("Fork tooltip is missing.");
        await fork.click();
        await until("fork session", async () => {
            const id = await session().getAttribute("data-session").catch(() => null);
            return id !== null && id !== original;
        }, 45_000);
        await until("fork draft", async () => await input.inputValue() === prompts[index], 45_000);
        for (let earlier = 0; earlier < index; earlier += 1) await row(prompts[earlier]).waitFor({ timeout: 45_000 });
        for (let later = index; later < prompts.length; later += 1) {
            if (await row(prompts[later]).count() !== 0) throw new Error(`Fork included ${prompts[later]}.`);
        }
        for (let later = index; later < prompts.length; later += 1) await send(prompts[later]);
    };

    for (let index = 0; index < prompts.length; index += 1) {
        await forkAndRebuild(index);
        const rewoundId = await session().getAttribute("data-session");
        await input.fill("Existing composer draft");
        await row(prompts[index]).getByRole("button", { name: "Rewind to here" }).click();
        const dialog = page.getByRole("dialog", { name: "Rewind to this message?" });
        await dialog.waitFor({ timeout: 45_000 });
        const text = await dialog.innerText();
        if (!text.includes("Keeps") || !text.includes("sets aside") || !text.includes("Files are not rolled back") || !text.includes("existing draft stays")) throw new Error(`Incomplete rewind preview: ${text}`);
        if (index === 1) await dialog.screenshot({ path: join(shots, "message-actions-confirmation.png") });
        await dialog.getByRole("button", { name: "Cancel" }).click();
        await row(prompts[index]).waitFor();
        if (await input.inputValue() !== "Existing composer draft") throw new Error("Cancel changed the draft.");
        await row(prompts[index]).getByRole("button", { name: "Rewind to here" }).click();
        await dialog.getByRole("button", { name: "Rewind", exact: true }).click();
        await until("rewound draft", async () => (await input.inputValue()).includes(`Existing composer draft\n${prompts[index]}`), 45_000);
        for (let earlier = 0; earlier < index; earlier += 1) await row(prompts[earlier]).waitFor();
        for (let later = index; later < prompts.length; later += 1) {
            await row(prompts[later]).waitFor({ state: "detached", timeout: 45_000 });
        }
        await page.reload();
        await page.locator(`.session-row[data-session="${rewoundId}"]`).click({ timeout: 45_000 });
        await until("rewound session reopened", async () => await session().getAttribute("data-session") === rewoundId, 45_000);
        for (let earlier = 0; earlier < index; earlier += 1) await row(prompts[earlier]).waitFor({ timeout: 45_000 });
        for (let later = index; later < prompts.length; later += 1) {
            if (await row(prompts[later]).count() !== 0) throw new Error(`Reopened rewind retained ${prompts[later]}.`);
        }
    }

    const editDialog = () => page.getByRole("dialog", { name: "Rewind and send this edit?" });
    const confirmEdit = async () => {
        const dialog = editDialog();
        await dialog.waitFor({ timeout: 45_000 });
        const text = await dialog.innerText();
        if (!text.includes("Your edit replaces the original message and takes everything after it out of the conversation.") || !text.includes("Don't show again")) throw new Error(`Incomplete edit confirmation: ${text}`);
        await dialog.getByRole("button", { name: "Rewind and send", exact: true }).click();
    };

    for (let index = 0; index < prompts.length; index += 1) {
        await forkAndRebuild(index);
        const editedId = await session().getAttribute("data-session");
        await row(prompts[index]).getByRole("button", { name: "Edit", exact: true }).click();
        const editor = page.getByRole("textbox", { name: "Edit message" });
        await editor.waitFor({ timeout: 45_000 });
        const save = page.getByRole("button", { name: "Save", exact: true });
        await until("edit preview", async () => await save.isEnabled(), 45_000);
        if (index === 1) {
            await editor.fill("Cancelled edit");
            await editor.press("Escape");
            await editor.waitFor({ state: "detached" });
            await row(prompts[index]).waitFor();
            await row(prompts[index]).getByRole("button", { name: "Edit", exact: true }).click();
            await editor.waitFor();
            await until("second edit preview", async () => await save.isEnabled(), 45_000);
            await page.locator(".message-editor").screenshot({ path: join(shots, "message-actions-editor.png") });
            await editor.focus();
            await editor.press("End");
            await page.evaluate(() => { window.turnRenderStats = { enabled: true, commits: 0, matched: 0, renders: 0, ownerRenders: 0 }; });
            await editor.pressSequentially(" typing", { delay: 30 });
            await page.waitForTimeout(200);
            const editStats = await page.evaluate(() => { window.turnRenderStats.enabled = false; return window.turnRenderStats; });
            if (editStats.commits === 0 || editStats.matched === 0 || editStats.ownerRenders === 0) throw new Error(`The render observer did not see the editor update: ${JSON.stringify(editStats)}.`);
            if (editStats.renders !== 0) throw new Error(`An earlier turn re-rendered ${editStats.renders} times while typing in the editor.`);
        }
        const edited = `Edited ${prompts[index]}`;
        if (index === 0) {
            await editor.fill("Edited line one");
            await editor.press("Shift+Enter");
            await editor.type("edited line two");
            if (await editor.inputValue() !== "Edited line one\nedited line two") throw new Error("Shift+Enter did not add a line in the edit editor.");
            await editor.fill(edited);
            await editor.press("Enter");
            await editDialog().waitFor({ timeout: 45_000 });
            await editDialog().screenshot({ path: join(shots, "message-actions-edit-confirmation.png") });
            await editDialog().getByRole("button", { name: "Cancel", exact: true }).click();
            await editDialog().waitFor({ state: "detached" });
            await editor.waitFor();
            if (await editor.inputValue() !== edited) throw new Error("Cancel in the edit confirmation changed the text.");
            await editor.press("Enter");
        } else {
            await editor.fill(edited);
            await save.click();
        }
        await confirmEdit();
        await until("edited prompt sent", async () => requests.some((text) => text.includes(edited)), 45_000);
        await row(edited).waitFor({ timeout: 45_000 });
        await idle();
        for (let earlier = 0; earlier < index; earlier += 1) await row(prompts[earlier]).waitFor();
        for (let later = index + 1; later < prompts.length; later += 1) await row(prompts[later]).waitFor({ state: "detached", timeout: 45_000 });
        await page.reload();
        await page.locator(`.session-row[data-session="${editedId}"]`).click({ timeout: 45_000 });
        await row(edited).waitFor({ timeout: 45_000 });
        for (let earlier = 0; earlier < index; earlier += 1) await row(prompts[earlier]).waitFor({ timeout: 45_000 });
        for (let later = index + 1; later < prompts.length; later += 1) {
            if (await row(prompts[later]).count() !== 0) throw new Error(`Reopened edit retained ${prompts[later]}.`);
        }
    }

    // Don't show again suppresses the next edit confirmation from the same window.
    await row("Edited Last crow sails").getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("textbox", { name: "Edit message" }).waitFor({ timeout: 45_000 });
    await until("suppressed edit preview", async () => await page.getByRole("button", { name: "Save", exact: true }).isEnabled(), 45_000);
    await page.getByRole("textbox", { name: "Edit message" }).fill("Suppressed edit");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await editDialog().waitFor({ timeout: 45_000 });
    await editDialog().getByRole("checkbox", { name: "Don't show again" }).check();
    await editDialog().getByRole("button", { name: "Rewind and send", exact: true }).click();
    await until("suppressed edit sent", async () => requests.some((text) => text.includes("Suppressed edit")), 45_000);
    await row("Suppressed edit").waitFor({ timeout: 45_000 });
    await idle();
    await row("Suppressed edit").getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("textbox", { name: "Edit message" }).waitFor({ timeout: 45_000 });
    await until("second suppressed edit preview", async () => await page.getByRole("button", { name: "Save", exact: true }).isEnabled(), 45_000);
    await page.getByRole("textbox", { name: "Edit message" }).fill("Second suppressed edit");
    await page.getByRole("textbox", { name: "Edit message" }).press("Enter");
    await until("second suppressed edit sent", async () => requests.some((text) => text.includes("Second suppressed edit")), 45_000);
    if (await editDialog().count() !== 0) throw new Error("Don't show again did not suppress the next edit confirmation.");
    await row("Second suppressed edit").waitFor({ timeout: 45_000 });
    await page.evaluate(() => localStorage.removeItem("vera.edit-confirm"));

    await returnOriginal();
    await page.locator(".session-page:not([hidden]) .turn-actions").first().getByRole("button", { name: "Reply menu" }).click();
    await page.getByRole("menuitem", { name: "Rewind or Fork…" }).waitFor();
    await page.locator('[role="menu"]').last().screenshot({ path: join(shots, "message-actions-assistant-menu.png") });
    await page.keyboard.press("Escape");

    const dropPreviews = async () => app.evaluate(({ ipcMain }) => {
        const channel = "vera:session-send";
        const original = ipcMain.listeners(channel)[0];
        if (original === undefined) throw new Error("Session send handler missing.");
        const filter = (event, pane, text) => {
            if (typeof text === "string" && text.includes('"type":"preview_timeline_action"')) return;
            original(event, pane, text);
        };
        globalThis.messageActionSendFilter = { original, filter };
        ipcMain.removeListener(channel, original);
        ipcMain.on(channel, filter);
    });
    const restorePreviews = async () => app.evaluate(({ ipcMain }) => {
        const { original, filter } = globalThis.messageActionSendFilter;
        ipcMain.removeListener("vera:session-send", filter);
        ipcMain.on("vera:session-send", original);
    });
    const disconnect = async () => app.evaluate(({ BrowserWindow }, agentId) => {
        BrowserWindow.getAllWindows()[0].webContents.send("vera:event", { type: "session_closed", pane: "main", agentId, reason: "Trial connection closed." });
    }, original);
    await dropPreviews();
    await row(prompts[0]).getByRole("button", { name: "Rewind to here" }).click();
    for (const label of ["Fork from here", "Rewind to here", "Edit"]) {
        const button = row(prompts[0]).getByRole("button", { name: label, exact: true });
        if (await button.getAttribute("aria-disabled") !== "true" || !String(await button.getAttribute("aria-description")).includes("Finish the current message action first.")) {
            throw new Error(`${label} did not explain the pending action on its own row.`);
        }
    }
    await page.getByText("The preview did not answer. Check the connection and try again.").waitFor({ timeout: 20_000 });
    await row(prompts[0]).getByRole("button", { name: "Edit", exact: true }).click();
    const pendingEditor = page.getByRole("textbox", { name: "Edit message" });
    await pendingEditor.fill("Typing during preview");
    await page.getByRole("button", { name: "Retry preview" }).waitFor({ timeout: 20_000 });
    if (await pendingEditor.inputValue() !== "Typing during preview") throw new Error("Preview timeout lost typed text.");
    await restorePreviews();
    await page.getByRole("button", { name: "Retry preview" }).click();
    await until("retried preview", async () => await page.getByRole("button", { name: "Save", exact: true }).isEnabled(), 45_000);
    if (await pendingEditor.inputValue() !== "Typing during preview") throw new Error("Retry changed typed text.");
    await pendingEditor.press("Escape");
    await dropPreviews();
    await row(prompts[0]).getByRole("button", { name: "Edit", exact: true }).click();
    await pendingEditor.fill("Typing before disconnect");
    await disconnect();
    await page.getByRole("button", { name: "Retry preview" }).waitFor({ timeout: 20_000 });
    if (await pendingEditor.inputValue() !== "Typing before disconnect") throw new Error("Disconnect lost the edit.");
    await pendingEditor.press("Escape");
    await restorePreviews();
    await page.reload();
    await returnOriginal();
    await dropPreviews();
    await row(prompts[0]).getByRole("button", { name: "Rewind to here" }).click();
    await disconnect();
    await page.getByText("The preview did not answer. Check the connection and try again.").waitFor({ timeout: 20_000 });
    await restorePreviews();
    await page.reload();
    await returnOriginal();
    await input.fill("Hold the crow");
    await input.press("Enter");
    await until("running turn", async () => await page.locator(".send-button:visible").getAttribute("data-mode") === "stop", 45_000);
    await input.fill("Queued crow");
    await input.press("Enter");
    await page.locator('.session-page:not([hidden]) .queue-strip .queue-first:has-text("Queued crow")').waitFor({ timeout: 45_000 });
    for (const label of ["Fork from here", "Rewind to here", "Edit"]) {
        const action = row(prompts[0]).getByRole("button", { name: label, exact: true });
        if (await action.getAttribute("aria-disabled") !== "true") throw new Error(`${label} remained enabled during a turn with a queued prompt.`);
    }
    await page.evaluate(() => { window.turnRenderStats = { enabled: true, commits: 0, matched: 0, renders: 0, ownerRenders: 0 }; });
    for (const piece of [" one", " two", " three"]) {
        slowResponse.write(streamChunk("crow-0", { content: piece }));
        await page.waitForTimeout(200);
    }
    await page.waitForTimeout(1300);
    const stats = await page.evaluate(() => { window.turnRenderStats.enabled = false; return window.turnRenderStats; });
    if (stats.commits === 0 || stats.matched === 0) throw new Error(`The React render observer did not find the earlier turn: ${JSON.stringify(stats)}.`);
    if (stats.renders !== 0) throw new Error(`An earlier turn re-rendered ${stats.renders} times during streaming.`);
    await input.press("ArrowUp");
    await until("queued prompt withdrawn", async () => await input.inputValue() === "Queued crow", 45_000);
    await input.fill("");
    releaseSlow();
    await idle();
    await chooseAddRow(page.locator(".session-page:not([hidden])"), /^Add files or photos/);
    await page.waitForSelector('.chip-file[data-attaching="false"]');
    await input.fill("Crow image prompt");
    await input.press("Enter");
    await row("Crow image prompt").waitFor({ timeout: 45_000 });
    await idle();
    const imageRow = row("Crow image prompt");
    const imageRewind = imageRow.getByRole("button", { name: "Rewind to here" });
    await imageRewind.waitFor({ timeout: 45_000 });
    if (await imageRewind.getAttribute("aria-disabled") !== "true" || !String(await imageRewind.getAttribute("aria-description")).includes("Prompts with images cannot be rewound.")) throw new Error("Image rewind restriction is missing.");
    const imageFork = imageRow.getByRole("button", { name: "Fork from here" });
    if (!String(await imageFork.getAttribute("aria-description")).toLowerCase().includes("images are not copied")) throw new Error("Image fork warning is missing.");
    await imageRow.screenshot({ path: join(shots, "message-actions-image.png") });
    await imageFork.click();
    await until("image fork draft", async () => await input.inputValue() === "Crow image prompt", 45_000);
    if (await page.locator(".session-page:not([hidden]) .chip-file").count() !== 0) throw new Error("Image fork copied an image into the composer.");
    await returnOriginal();
    await page.reload();
    await page.locator(`.session-row[data-session="${original}"]`).click({ timeout: 45_000 });
    for (const text of prompts) await row(text).waitFor({ timeout: 45_000 });
    await row("Crow image prompt").waitFor({ timeout: 45_000 });
    console.log("message actions e2e passed");
} catch (error) {
    failed = true;
    console.error(error);
    console.error("Provider saw:", requests);
    if (page !== undefined) console.error("Page text:", await page.locator(".app").first().innerText().catch(() => "unreadable"));
} finally {
    releaseSlow();
    await trial.cleanup();
    provider.closeAllConnections();
    await new Promise((resolve) => provider.close(resolve));
}
process.exit(failed ? 1 : 0);
