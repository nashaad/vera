// Chat test for the desktop shell. Run with: node clients/desktop/test/chat.e2e.mjs
// A chat is a session with no folder of its own choosing; the host gives it a folder under the home.

import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

import { configureFauxHome, streamChunk, until } from "./faux-home.mjs";
import { setSidebarGrouping } from "./sidebar.mjs";
import { startTrial } from "./trial.mjs";

const REPLY = "Crows sail past the reef.";
const LONG_TIMEOUT = 45_000;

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
        const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
        if (body.stream === false) {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify({
                id: "reply",
                model: body.model,
                choices: [{ index: 0, message: { role: "assistant", content: REPLY }, finish_reason: "stop" }],
                usage,
            }));
            return;
        }
        response.writeHead(200, { "content-type": "text/event-stream" });
        let closed = false;
        response.on("close", () => { closed = true; });
        for (const part of REPLY.split(/(?= )/)) {
            if (closed) return;
            response.write(streamChunk(body.model, { content: part }));
            await new Promise((resolve) => setTimeout(resolve, 40));
        }
        if (closed) return;
        response.write(`data: ${JSON.stringify({ id: "reply", object: "chat.completion.chunk", model: body.model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage })}\n\n`);
        response.end("data: [DONE]\n\n");
    });
});

// The first prompt of a session is a heading, later ones are bubbles.
const USER = ":is(.user-turn, .user-bubble)";
const chipLabel = (name) => `.context-chips .chip-label:text-is("${name}")`;

const trial = startTrial();
let failed = false;
let page;

try {
    await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
    configureFauxHome(trial.home, provider.address().port);
    trial.writeFlags({ contextPill: "on" });
    const folders = join(trial.home, "..", "folders");
    const vanished = join(folders, "vanished");
    const kept = join(folders, "kept");
    const doomed = join(folders, "doomed");
    for (const folder of [vanished, kept, doomed]) mkdirSync(folder, { recursive: true });

    const app = await trial.launch();
    // The native folder picker answers with whichever folder the test sets last.
    await app.evaluate(({ dialog }) => {
        globalThis.nextFolder = "";
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [globalThis.nextFolder] });
    });
    const pickFolder = async (folder) => {
        await app.evaluate((_, path) => { globalThis.nextFolder = path; }, folder);
        await page.locator(".context-chips").getByRole("button", { name: /No folder|vanished|kept|doomed/ }).click();
        await page.getByRole("menuitem", { name: /Open folder/ }).click();
    };

    page = await app.firstWindow();
    await page.waitForSelector(".app[data-sessions=\"0\"]", { timeout: LONG_TIMEOUT });
    await setSidebarGrouping(page, "folder");
    await trial.waitForHost();

    const input = page.locator(".composer-input");
    const startSession = async (text) => {
        await input.fill(text);
        await input.press("Enter");
        await page.waitForSelector("[data-session][data-phase=\"attached\"]", { timeout: LONG_TIMEOUT });
        await page.waitForSelector(`${USER}:text-is("${text}")`, { timeout: 30_000 });
        await page.waitForSelector(`text=${REPLY}`, { timeout: 30_000 });
    };
    const attachedId = async () => page.locator("[data-session][data-phase=\"attached\"]").first().getAttribute("data-session");
    const openFromSidebar = async (id) => {
        await page.click(`.session-row[data-session="${id}"]`);
        await page.waitForSelector(`[data-session="${id}"][data-phase="attached"]`, { timeout: LONG_TIMEOUT });
    };
    const newChat = async () => {
        await page.click(".nav-row[data-page=\"home\"]");
        await page.waitForSelector("main[data-page=\"home\"]");
    };

    // Two sessions in folders; one folder is then removed from disk.
    await page.waitForSelector(chipLabel("No folder"));
    await pickFolder(vanished);
    await page.waitForSelector(chipLabel("vanished"));
    await startSession("Hello vanished");
    const vanishedId = await attachedId();
    await newChat();
    await pickFolder(kept);
    await page.waitForSelector(chipLabel("kept"));
    await startSession("Hello kept");
    const keptId = await attachedId();

    await newChat();
    const sessionIdsBeforeBroadcast = await page.locator(".session-row[data-session]").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-session")).sort());
    const longBroadcast = "Hoist the sails\nRaise the anchor\nWatch the waves\nFollow the stars";
    await input.fill(`@all ${longBroadcast}`);
    await page.getByText("Message all: 2 sessions.", { exact: true }).waitFor({ timeout: LONG_TIMEOUT });
    await input.press("Enter");
    await page.getByText("Sent to 2 sessions", { exact: true }).waitFor({ timeout: LONG_TIMEOUT });
    if (await page.locator('main[data-page="home"]').count() !== 1) throw new Error("The broadcast left New Chat.");
    const sessionIdsAfterBroadcast = await page.locator(".session-row[data-session]").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-session")).sort());
    if (JSON.stringify(sessionIdsAfterBroadcast) !== JSON.stringify(sessionIdsBeforeBroadcast)) throw new Error("The broadcast created a session.");
    await openFromSidebar(keptId);
    const broadcast = page.locator('.inbox-banner[data-kind="attention"]');
    await broadcast.getByText("From New Chat, sent to all", { exact: true }).waitFor({ timeout: LONG_TIMEOUT });
    await broadcast.getByText("Hoist the sails", { exact: false }).waitFor();
    if (await broadcast.getByRole("button", { name: "Open it" }).count() !== 0) throw new Error("A New Chat broadcast offered a source link.");
    if ((await broadcast.innerText()).includes("Follow the stars")) throw new Error("The long delivery was not collapsed.");
    await broadcast.getByRole("button", { name: "Show all" }).click();
    await broadcast.getByText("Follow the stars", { exact: false }).waitFor();
    await broadcast.getByRole("button", { name: "Show less" }).click();
    if ((await broadcast.innerText()).includes("Follow the stars")) throw new Error("The long delivery did not collapse again.");
    const keptSessionPath = join(trial.home, "runtime", "sessions", `${keptId}.jsonl`);
    await until("the New Chat delivery origin", () => {
        if (!existsSync(keptSessionPath)) return false;
        const lines = readFileSync(keptSessionPath, "utf8").split("\n");
        lines.pop();
        return lines.filter(Boolean).some((line) => {
            const entry = JSON.parse(line);
            return entry.type === "delivery" && entry.content === longBroadcast
                && entry.facts?.type === "message_all" && entry.facts.origin === "new_chat";
        });
    });

    const emptySession = await page.evaluate(() => window.veraDesktop.createSession(undefined));
    if (!emptySession.ok) throw new Error(`Could not create the empty sender: ${emptySession.reason}`);
    const emptyId = emptySession.agentId;
    const emptyRow = page.locator(`.session-row[data-session="${emptyId}"]`);
    await emptyRow.waitFor({ timeout: LONG_TIMEOUT });
    const emptyTitle = await emptyRow.getAttribute("title");
    if (!emptyTitle) throw new Error("The empty sender has no visible title.");
    await openFromSidebar(emptyId);
    await page.getByText("Nothing has been said in this session yet.", { exact: true }).waitFor();
    await input.fill("@all Chart the harbor");
    await page.getByText("Message all: 2 sessions.", { exact: true }).waitFor({ timeout: LONG_TIMEOUT });
    await input.press("Enter");
    await page.getByText("Sent to 2 sessions", { exact: true }).waitFor({ timeout: LONG_TIMEOUT });
    await page.getByText("Nothing has been said in this session yet.", { exact: true }).waitFor();
    if (await page.locator('.inbox-banner[data-kind="attention"]').count() !== 0) throw new Error("The empty sender received its own broadcast.");
    await openFromSidebar(keptId);
    const fromEmpty = page.locator('.inbox-banner[data-kind="attention"]').filter({ hasText: "Chart the harbor" });
    await fromEmpty.getByText(`From ${emptyTitle}, sent to all`, { exact: true }).waitFor({ timeout: LONG_TIMEOUT });
    await fromEmpty.getByRole("button", { name: "Open it" }).click();
    await page.waitForSelector(`[data-session="${emptyId}"][data-phase="attached"]`, { timeout: LONG_TIMEOUT });
    await page.getByText("Nothing has been said in this session yet.", { exact: true }).waitFor();
    await openFromSidebar(keptId);

    await page.locator('.nav-row[data-page="work"]').click();
    const work = page.locator('main[data-page="work"]');
    await work.waitFor();
    const workToggle = work.getByRole("button", { name: "Message all", exact: true });
    await until("Work message all to be available", () => workToggle.isEnabled());
    const headingBefore = await work.locator(".page-title").boundingBox();
    const ledeBefore = await work.locator(".page-lede").boundingBox();
    await workToggle.click();
    const workForm = work.locator(".message-all-form");
    const workDraft = workForm.locator("textarea");
    const workSend = workForm.getByRole("button", { name: "Send", exact: true });
    await workDraft.waitFor();
    if (!(await workSend.isDisabled())) throw new Error("An empty Work broadcast can be sent.");
    const headingAfter = await work.locator(".page-title").boundingBox();
    const ledeAfter = await work.locator(".page-lede").boundingBox();
    const formBounds = await workForm.boundingBox();
    const pageBounds = await work.locator(".page-inner").boundingBox();
    const groupingBounds = await work.locator(".work-grouping").boundingBox();
    if (!headingBefore || !headingAfter || !ledeBefore || !ledeAfter || !formBounds || !pageBounds || !groupingBounds
        || Math.abs(headingBefore.x - headingAfter.x) > 0.5 || Math.abs(headingBefore.y - headingAfter.y) > 0.5
        || Math.abs(ledeBefore.x - ledeAfter.x) > 0.5 || Math.abs(ledeBefore.y - ledeAfter.y) > 0.5
        || Math.abs(formBounds.width - pageBounds.width) > 0.5
        || formBounds.y < ledeAfter.y + ledeAfter.height || groupingBounds.y < formBounds.y + formBounds.height) {
        throw new Error("The Work broadcast form moved the heading or is not full width below the subtitle.");
    }
    await workDraft.fill("Keep this draft");
    await workForm.getByRole("button", { name: "Cancel" }).click();
    await workForm.waitFor({ state: "detached" });
    await workToggle.click();
    if (await workDraft.inputValue() !== "Keep this draft") throw new Error("Cancel discarded the Work draft.");
    await workToggle.click();
    await workForm.waitFor({ state: "detached" });
    await workToggle.click();
    if (await workDraft.inputValue() !== "Keep this draft") throw new Error("The toggle discarded the Work draft.");
    await workSend.press("Escape");
    await workForm.waitFor({ state: "detached" });
    await workToggle.click();
    if (await workDraft.inputValue() !== "Keep this draft") throw new Error("Escape discarded the Work draft.");
    const archived = await page.evaluate(async (ids) => Promise.all(ids.map((id) => window.veraDesktop.setSessionArchived(id, true))), [keptId, vanishedId]);
    if (archived.some((result) => !result.ok)) throw new Error("Could not set up the empty Work recipient list.");
    await work.getByText("No open sessions to message.", { exact: true }).waitFor({ timeout: LONG_TIMEOUT });
    if (!(await workSend.isDisabled())) throw new Error("Work enabled Send with no recipients.");
    await workToggle.click();
    await workForm.waitFor({ state: "detached" });
    const unarchived = await page.evaluate(async (ids) => Promise.all(ids.map((id) => window.veraDesktop.setSessionArchived(id, false))), [keptId, vanishedId]);
    if (unarchived.some((result) => !result.ok)) throw new Error("Could not restore Work recipients.");
    await until("Work message all to be available again", () => workToggle.isEnabled());
    await workToggle.click();
    if (await workDraft.inputValue() !== "Keep this draft") throw new Error("Closing with no recipients discarded the Work draft.");
    await workForm.getByRole("button", { name: "Cancel" }).click();
    await openFromSidebar(keptId);

    await page.locator(".context-pill .pill-label").waitFor();

    // Switching between sessions never draws the opening or empty text, not even for one frame.
    await page.evaluate(() => {
        window.flashes = [];
        new MutationObserver(() => {
            for (const node of document.querySelectorAll(".transcript-empty, .session-message")) window.flashes.push(node.textContent);
            const hint = document.querySelector(".composer-input")?.getAttribute("placeholder") ?? "";
            if (/Opening|Not connected/.test(hint)) window.flashes.push(hint);
            const contextLabel = document.querySelector(".context-pill .pill-label");
            const contextValue = contextLabel?.querySelector(".pill-label-value")?.textContent?.trim();
            if (contextLabel?.getAttribute("data-opening") === "true" && (contextValue === "–" || contextValue === "-")) {
                window.flashes.push("context placeholder");
            }
        }).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    });
    for (const id of [vanishedId, keptId, vanishedId, keptId]) {
        await openFromSidebar(id);
        await page.waitForSelector(`.transcript-scroll[data-session="${id}"] >> text=${REPLY}`, { timeout: 10_000 });
    }
    const flashes = await page.evaluate(() => window.flashes);
    if (flashes.length > 0) throw new Error(`Switching sessions flashed: ${JSON.stringify([...new Set(flashes)])}`);

    const routeKey = "vera.desktop.current-session-route";
    await page.reload();
    await page.waitForSelector(`.transcript-scroll[data-session="${keptId}"] >> text=${REPLY}`, { timeout: LONG_TIMEOUT });
    const restoredRoute = await page.evaluate((key) => {
        const value = window.sessionStorage.getItem(key);
        return value === null ? null : JSON.parse(value);
    }, routeKey);
    if (restoredRoute?.kind !== "session" || restoredRoute.agentId !== keptId) {
        throw new Error(`The open session route was not restored: ${JSON.stringify(restoredRoute)}`);
    }

    await page.evaluate(({ key, route }) => window.sessionStorage.setItem(key, JSON.stringify(route)), {
        key: routeKey,
        route: { kind: "session", agentId: "missing-session-on-reload", title: "Missing session" },
    });
    await page.reload();
    await page.locator('main[data-page="home"]').waitFor({ timeout: LONG_TIMEOUT });
    await page.waitForFunction((key) => window.sessionStorage.getItem(key) === null, routeKey, { timeout: LONG_TIMEOUT });

    // The host lists the folder by its real path, which differs from the temp path where /var is a link.
    const vanishedPath = realpathSync(vanished);
    rmSync(vanished, { recursive: true, force: true });

    // Opening the session whose folder was removed says so: the chip keeps the name and the notice gives the path.
    await openFromSidebar(vanishedId);
    const missingChip = page.locator(".context-chips .chip[data-missing=\"true\"]");
    await missingChip.waitFor();
    if ((await missingChip.getAttribute("title")) !== "Folder missing") throw new Error("The missing chip has the wrong title.");
    if ((await missingChip.innerText()).trim() !== "vanished") throw new Error("The missing chip lost the folder name.");
    await page.waitForSelector(`.composer-notice[data-tone="warning"]:text-is("The folder ${vanishedPath} no longer exists.")`);

    // A folder that exists shows no warning; the check runs again when the window is focused.
    await openFromSidebar(keptId);
    await page.waitForSelector(chipLabel("kept"));
    if (await missingChip.count() !== 0) throw new Error("A folder that exists is shown as missing.");
    rmSync(kept, { recursive: true, force: true });
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await missingChip.waitFor();
    mkdirSync(kept, { recursive: true });
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await missingChip.waitFor({ state: "detached" });

    // New Chat starts with no folder. The menu offers the folder that still exists, not the removed one.
    await newChat();
    await page.waitForSelector(chipLabel("No folder"));
    await page.getByRole("button", { name: /No folder/ }).click();
    await page.getByRole("menuitem", { name: /kept/ }).waitFor();
    if (await page.locator(".folder-item-name:text-is(\"vanished\")").count() !== 0) throw new Error("The removed folder is still offered.");
    await page.keyboard.press("Escape");
    await page.waitForSelector(".folder-menu", { state: "detached" });
    await page.waitForSelector(chipLabel("No folder"));

    // Typing and Enter with no folder starts a chat.
    await startSession("Hello chat");
    await page.waitForSelector(chipLabel("Chat"));
    const agentId = await attachedId();
    const chatsGroup = page.locator(".session-group:has(.group-title:text-is(\"Chats\"))");
    await chatsGroup.locator(`.session-row[data-session="${agentId}"]`).waitFor();
    if (await page.locator(".session-group").count() !== 3) throw new Error("Expected the Chats group beside two folder groups.");
    const files = join(trial.home, "runtime", "sessions", `${agentId}.jsonl.files`);
    await until("the chat's own folder", async () => existsSync(files) && statSync(files).isDirectory());

    // A failed create reads as an error and keeps what was typed.
    await newChat();
    await pickFolder(doomed);
    await page.waitForSelector(chipLabel("doomed"));
    rmSync(doomed, { recursive: true, force: true });
    await input.fill("Hello doomed");
    await input.press("Enter");
    const alert = page.locator(".composer-notice[role=\"alert\"]");
    await alert.waitFor({ timeout: 30_000 });
    if ((await input.inputValue()) !== "Hello doomed") throw new Error("The typed text was not kept.");
    console.log("chat e2e passed");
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
