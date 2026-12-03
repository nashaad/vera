// Chat tab test for the desktop shell. Run with: node clients/desktop/test/chattab.e2e.mjs
// Help opens a Chat tab in the right pane while the main pane stays on New Chat. The tile, the "+" launcher
// and the command palette start Help chats too, the kind stops at its limit, and confirmed Help chats are restored.

import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

import { configureFauxHome, streamChunk, until } from "./faux-home.mjs";
import { closeApp, MODIFIER, press, startTrial } from "./trial.mjs";

const FULL = "Close a Chat tab to open another.";
const LIMIT = 6;
const QUESTION = "What should the crow keep ready?";
const REPLY = "The crow keeps the map ready.";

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
        if (body.stream === false) {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify({
                id: "reply",
                model: body.model,
                choices: [{ index: 0, message: { role: "assistant", content: "Crow map" }, finish_reason: "stop" }],
                usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
            }));
            return;
        }
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(streamChunk(body.model, { role: "assistant", content: REPLY }, "stop"));
        response.end("data: [DONE]\n\n");
    });
});

const trial = startTrial();
let failed = false;
let page;
let app;

const pane = '[data-location="rightPane"]';
const strip = `${pane} [data-switcher="rightPane"]`;
const chatTabs = () => page.locator(`${strip} [data-tab][data-container="core.chat"]`);
const activeBody = () => page.locator(`.live-content-layer [data-placement="rightPane"][data-tab-body]:not([hidden])`);
const savedLayout = () => {
    const path = join(trial.home, "machine", "desktop", "layout.json");
    return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined;
};

async function boot() {
    app = await trial.launch();
    page = await app.firstWindow();
    await page.waitForSelector(".app[data-sessions]", { timeout: 45_000 });
    await trial.waitForHost();
}

async function attached(body) {
    await body.locator('[data-session][data-phase="attached"]').waitFor({ timeout: 45_000 });
}

try {
    await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
    configureFauxHome(trial.home, provider.address().port);
    await boot();

    const help = page.locator(".help-button");
    await until("the Help button to enable", async () => !(await help.isDisabled()), 45_000);
    if ((await help.innerText()).trim() !== "Help") throw new Error("The Help button has no label.");
    if (await page.locator(".home-composer").count() !== 1) throw new Error("The window did not start on New Chat.");
    if (await page.locator(pane).count() !== 0) throw new Error("The right pane is open before Help was pressed.");

    // Help on New Chat opens the pane on a Chat tab holding the chat, and leaves the main pane alone.
    await help.click();
    await chatTabs().first().waitFor({ timeout: 10_000 });
    if ((await chatTabs().first().getAttribute("data-active")) !== "true") throw new Error("The Chat tab is not the active one.");
    const body = activeBody();
    await body.locator('.chat-view[data-chat="help"]').waitFor({ timeout: 10_000 });
    await attached(body);
    await body.locator(".composer-input").waitFor();
    if (await page.locator(".home-composer").count() !== 1) throw new Error("Help took over the main pane.");
    if (await page.locator('.live-content-layer [data-placement="center"] [data-session]').count() !== 0) throw new Error("A session opened in the main pane.");
    if (!/Help/.test(await chatTabs().first().innerText())) throw new Error("The Chat tab is not titled Help.");
    if ((await body.locator(".session-page").getAttribute("data-pane")) === "main") throw new Error("The Chat tab reads the main pane.");

    // The main pane's composer still starts its own chat while a Chat tab is open.
    await page.locator(".home-composer .composer-input").fill("A line for later");
    await page.locator(".home-composer .composer-input").fill("");

    // Closing the last tab brings the tiles back; the Help tile and the launcher's Help row each start a new chat.
    await chatTabs().first().hover();
    await page.locator(`${strip} .switcher-close`).first().click();
    await page.waitForSelector("[data-pane-tiles]", { timeout: 5_000 });
    await page.locator('[data-pane-tile="core.chat"]').click();
    await chatTabs().first().waitFor({ timeout: 10_000 });
    await attached(activeBody());
    await page.locator("[data-pane-launcher]").click();
    await page.locator('[data-pane-option="core.chat"]').click();
    await until("a second Chat tab", async () => (await chatTabs().count()) === 2);
    await attached(activeBody());
    const sessions = await page.locator('.live-content-layer [data-placement="rightPane"][data-container-body="core.chat"]').evaluateAll((nodes) =>
        nodes.map((node) => [...node.querySelectorAll('.transcript-scroll[data-session]')].map((transcript) => transcript.getAttribute("data-session"))));
    if (sessions.length !== 2 || sessions.some((ids) => ids.length !== 1 || !ids[0]) || new Set(sessions.map((ids) => ids[0])).size !== 2) {
        throw new Error(`The two Chat tabs show ${JSON.stringify(sessions)}.`);
    }

    // The command the Help menu runs opens a third.
    await press(app, "K", [MODIFIER]);
    const palette = page.locator('input[aria-label="Command palette"]');
    await palette.waitFor({ timeout: 10_000 });
    await palette.fill("help chat");
    await page.locator('.palette-row[data-command="chat.help"]').waitFor({ timeout: 10_000 });
    await palette.press("Enter");
    await until("a third Chat tab", async () => (await chatTabs().count()) === 3);

    // Tabs hidden with the pane come back with it, and the chats reattach.
    await press(app, "B", [MODIFIER, "alt"]);
    await page.locator(pane).waitFor({ state: "detached", timeout: 5_000 });
    await press(app, "B", [MODIFIER, "alt"]);
    await until("the three tabs back", async () => (await chatTabs().count()) === 3);
    await attached(activeBody());

    // At the limit Help says so and creates no chat.
    while (await chatTabs().count() < LIMIT) {
        const count = await chatTabs().count();
        await help.click();
        await until("another Chat tab", async () => (await chatTabs().count()) === count + 1);
    }
    const bounds = await page.evaluate(() => {
        const pane = document.querySelector('[data-location="rightPane"]');
        const body = pane?.querySelector(".location-body");
        const strip = pane?.querySelector('.switcher[data-variant="pills"]');
        const live = document.querySelector('[data-placement="rightPane"]:not([hidden])');
        if (!pane || !body || !strip || !live) return null;
        return {
            paneScroll: pane.scrollLeft,
            stripOverflow: strip.scrollWidth > strip.clientWidth,
            paneLeft: pane.getBoundingClientRect().left,
            bodyLeft: body.getBoundingClientRect().left,
            liveLeft: live.getBoundingClientRect().left,
        };
    });
    if (!bounds || !bounds.stripOverflow || bounds.paneScroll !== 0 || Math.abs(bounds.bodyLeft - bounds.paneLeft) > 2 || Math.abs(bounds.liveLeft - bounds.bodyLeft) > 1) {
        throw new Error(`The overflowing tab strip displaced the pane: ${JSON.stringify(bounds)}.`);
    }
    const sessionCount = await page.locator(".app").getAttribute("data-sessions");
    await help.click();
    await page.waitForSelector(`.toast-text:has-text("${FULL}")`, { timeout: 5_000 });
    if ((await chatTabs().count()) !== LIMIT) throw new Error("Help opened a tab past the limit.");
    if ((await page.locator('[data-pane-launcher]').getAttribute("aria-disabled")) === "true") throw new Error("The launcher is disabled while other kinds can open.");
    await page.locator("[data-pane-launcher]").click();
    if ((await page.locator('[data-pane-option="core.chat"]').getAttribute("aria-disabled")) !== "true") throw new Error("Help is offered past the Chat limit.");
    await page.keyboard.press("Escape");
    if ((await page.locator(".app").getAttribute("data-sessions")) !== sessionCount) throw new Error("Help at the limit created a session.");

    // Confirm each Help tab's session, then check their saved identities and restoration.
    const opened = [];
    for (let index = 0; index < LIMIT; index += 1) {
        const tab = chatTabs().nth(index);
        const id = await tab.getAttribute("data-tab");
        if (!id) throw new Error("A Help tab has no identity.");
        await tab.click();
        const body = page.locator(`.live-content-layer [data-placement="rightPane"][data-tab-body=${JSON.stringify(id)}]`);
        await attached(body);
        const session = await body.locator('[data-session][data-phase="attached"]').first().getAttribute("data-session");
        if (!session) throw new Error(`Help tab ${id} has no session identity.`);
        opened.push({ id, session });
    }
    if (new Set(opened.map((entry) => entry.session)).size !== LIMIT) throw new Error("Help tabs share a session.");
    const active = opened[opened.length - 1];
    await activeBody().locator(".composer-input").fill(QUESTION);
    await activeBody().locator(".composer-input").press("Enter");
    await activeBody().getByText(REPLY).waitFor({ timeout: 45_000 });
    await until("the Help turn to end", async () => (await activeBody().locator(".send-button").getAttribute("data-mode")) === "send");
    await until("the confirmed Help tabs to be saved", async () => {
        const saved = savedLayout();
        if (!Array.isArray(saved?.tabs) || saved.locations?.rightPane?.active !== active.id) return false;
        const entries = saved.tabs.filter((entry) => entry.container === "core.chat");
        return entries.length === opened.length && opened.every((expected, index) => entries[index].id === expected.id
            && entries[index].session?.kind === "help" && entries[index].session.agentId === expected.session);
    }, 45_000);
    await closeApp(app);
    await boot();
    await until("all Help tabs to return", async () => (await chatTabs().count()) === opened.length, 45_000);
    const ids = await chatTabs().evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-tab")));
    if (JSON.stringify(ids) !== JSON.stringify(opened.map((entry) => entry.id))) throw new Error(`The restored tabs are ${JSON.stringify(ids)}.`);
    const restoredActive = page.locator(`${strip} [data-tab=${JSON.stringify(active.id)}][data-container="core.chat"]`);
    await until("the restored Help tab to be active", async () => (await restoredActive.getAttribute("data-active")) === "true", 45_000);
    for (const expected of opened) {
        await page.locator(`${strip} [data-tab=${JSON.stringify(expected.id)}][data-container="core.chat"]`).click();
        const body = page.locator(`.live-content-layer [data-placement="rightPane"][data-tab-body=${JSON.stringify(expected.id)}]`);
        await body.locator('.chat-view[data-chat="help"]').waitFor({ timeout: 45_000 });
        await attached(body);
        const session = await body.locator('[data-session][data-phase="attached"]').first().getAttribute("data-session");
        if (session !== expected.session) throw new Error(`Help tab ${expected.id} attached to ${session}, not ${expected.session}.`);
    }
    await activeBody().getByText(QUESTION).waitFor({ timeout: 45_000 });
    await activeBody().getByText(REPLY).waitFor({ timeout: 45_000 });

    console.log("chat tab e2e passed");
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
