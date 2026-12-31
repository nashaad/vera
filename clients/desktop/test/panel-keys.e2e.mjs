// Keys in a focused project panel. Run with: node clients/desktop/test/panel-keys.e2e.mjs
// Previous and Next move between Threads and Context, from the window or from the panel's own view,
// and leave the sidebar and the open chat alone. Close Tab leaves those views as they are, returns an
// opened thread to the list, also with neither pane focused, and closes an ordinary tab. Holding the modifier in the panel view or a web
// page shows the sidebar's shortcut badges until it is released, and a number there opens a sidebar item.

import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

import { configureFauxHome, streamChunk } from "./faux-home.mjs";
import { MODIFIER, press, startTrial } from "./trial.mjs";

const LONG_TIMEOUT = 45_000;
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
        response.writeHead(200, { "content-type": "text/event-stream" });
        const last = body.messages.at(-1);
        if (last?.role === "user" && JSON.stringify(last.content).includes("Start the lookout")) {
            const call = { index: 0, id: "call-1", type: "function", function: { name: "start_thread", arguments: JSON.stringify({ title: "Lookout", brief: "Watch the crows." }) } };
            response.end(`${streamChunk(body.model, { role: "assistant", tool_calls: [call] }, "tool_calls")}data: [DONE]\n\n`);
            return;
        }
        response.write(streamChunk(body.model, { content: "The project is ready." }));
        response.write(`data: ${JSON.stringify({ id: "reply", object: "chat.completion.chunk", model: body.model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n\n`);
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
    const configPath = join(trial.home, "config.json");
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    config.experimental = { ...config.experimental, projects: true };
    writeFileSync(configPath, JSON.stringify(config, null, 2));
    const app = await trial.launch();
    page = await app.firstWindow();
    await page.waitForSelector('.app[data-sessions="0"]', { timeout: LONG_TIMEOUT });
    hostPid = await trial.waitForHost();
    await page.locator('.nav-row[data-page="projects"]').click();
    await page.locator(".project-new-button").waitFor({ timeout: LONG_TIMEOUT });
    await page.locator(".project-new-button").click();
    await page.locator('input[placeholder="Project title"]').fill("Crow chart");
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await page.locator('.composer-input[placeholder="Reply to Vera, or type / for commands"]').waitFor({ timeout: LONG_TIMEOUT });
    // Two pinned projects give the sidebar somewhere to step to.
    await page.locator('.nav-row[data-page="projects"]').click();
    await page.locator(".project-new-button").click();
    await page.locator('input[placeholder="Project title"]').fill("Heron chart");
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await page.locator('.nav-row[data-page="projects"]').click();
    for (const title of ["Crow chart", "Heron chart"]) {
        await page.locator(`.project-page-list .project-row[title="${title}"]`).hover();
        await page.getByRole("button", { name: `Pin ${title}`, exact: true }).click();
    }
    await page.locator('[data-location="sidebar"] .project-row[title="Heron chart"]').click();
    const composer = page.locator('[data-placement="center"] .composer-input[placeholder="Reply to Vera, or type / for commands"]');
    await composer.waitFor({ timeout: LONG_TIMEOUT });
    await page.waitForSelector('[data-project-tab="context"]', { timeout: LONG_TIMEOUT });

    // What a wrong step would change: the open chat and the project whose panel this is.
    const place = () => page.evaluate(() => [
        document.querySelector("main[data-page]")?.dataset.page,
        document.querySelector('[data-location="center"] [aria-owns]')?.getAttribute("aria-owns"),
    ].join(" "));
    const before = await place();
    const shown = () => page.locator('[data-switcher="rightPane"] [role="tab"][aria-selected="true"]').getAttribute("data-project-tab");
    const expectView = async (name, step) => {
        for (let attempt = 0; attempt < 30 && await shown() !== name; attempt += 1) await page.waitForTimeout(100);
        await page.waitForTimeout(200);
        const actual = await shown();
        const now = await place();
        if (actual !== name || now !== before) throw new Error(`${step}: expected ${name} at "${before}", got ${actual} at "${now}"`);
        console.log(`panel keys e2e: ${step}: ${name}`);
    };
    const sendToPanel = (type, keyCode, modifiers) => app.evaluate(({ webContents }, input) => {
        webContents.getAllWebContents().find((contents) => contents.getURL().endsWith("/panel.html")).sendInputEvent(input);
    }, { type, keyCode, modifiers });
    const pressInPanel = async (key) => {
        await sendToPanel("keyDown", key, [MODIFIER]);
        await sendToPanel("keyUp", key, [MODIFIER]);
    };

    await composer.click();
    await page.locator('[data-project-tab="context"]').click();
    await expectView("context", "clicked Context");
    await press(app, "]", [MODIFIER]);
    await expectView("threads", "next in the window");
    await press(app, "]", [MODIFIER]);
    await expectView("context", "next wraps");
    await press(app, "[", [MODIFIER]);
    await expectView("threads", "previous in the window");

    // The composer had the window's focus last; the keys now arrive in the panel's own view.
    await composer.click();
    await pressInPanel("]");
    await expectView("context", "next in the panel view");
    await pressInPanel("]");
    await expectView("threads", "next in the panel view again");
    await press(app, "]", [MODIFIER]);
    await expectView("context", "next in the window afterwards");

    const modifierKey = MODIFIER === "meta" ? "Meta" : "Control";
    const expectBadges = async (visible, when) => {
        await page.waitForFunction((expected) => (document.documentElement.dataset.modHeld === "true") === expected, visible, { timeout: 2_000 })
            .catch(() => { throw new Error(`Badges should be ${visible ? "shown" : "hidden"} ${when}.`); });
        console.log(`panel keys e2e: badges ${visible ? "shown" : "hidden"} ${when}`);
    };
    const hold = () => sendToPanel("keyDown", modifierKey, [MODIFIER]);
    const release = () => sendToPanel("keyUp", modifierKey, []);

    await hold();
    await expectBadges(true, "while the modifier is held in the panel");
    await release();
    await expectBadges(false, "after release in the panel");

    await hold();
    await expectBadges(true, "before a chord in the panel");
    await pressInPanel("]");
    await page.waitForTimeout(400);
    await expectBadges(true, "after a chord in the panel");
    await release();
    await expectBadges(false, "after release following the chord");

    await hold();
    await expectBadges(true, "before the release lands in the window");
    await app.evaluate(({ BrowserWindow }, keyCode) => {
        BrowserWindow.getAllWindows()[0].webContents.sendInputEvent({ type: "keyUp", keyCode, modifiers: [] });
    }, modifierKey);
    await expectBadges(false, "after release in the window");

    await hold();
    await expectBadges(true, "before the app loses focus");
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].emit("blur"); });
    await expectBadges(false, "after the app loses focus");

    await sendToPanel("keyDown", modifierKey, [MODIFIER]);
    await release();
    await page.waitForTimeout(400);
    await expectBadges(false, "after a tap shorter than the hold");
    // Close Tab, from the window and from the panel's own view.
    const closeTab = () => press(app, "w", [MODIFIER]);
    const tabs = () => page.evaluate(() => [...document.querySelectorAll("[data-switcher] [data-tab]")].map((tab) => tab.textContent).join(","));
    const expectState = async (what, check) => {
        for (let attempt = 0; attempt < 50 && !await check(); attempt += 1) await page.waitForTimeout(100);
        await page.waitForTimeout(300);
        if (!await check()) throw new Error(`Close Tab: ${what}; tabs ${await tabs()}, view ${await shown()}`);
        console.log(`panel keys e2e: ${what}`);
    };
    const windows = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
    const threadTab = () => page.locator('[data-switcher="rightPane"] [data-tab][aria-selected="true"]');
    const crumb = () => page.locator('[data-location="rightPane"] .project-breadcrumb');
    const onList = async () => await shown() === "threads" && await crumb().count() === 0;

    await composer.click();
    await composer.fill("Start the lookout");
    await composer.press("Enter");
    await crumb().waitFor({ timeout: LONG_TIMEOUT });
    await threadTab().waitFor();
    const withThread = await tabs();
    for (const view of ["context", "threads"]) {
        await page.locator(`[data-project-tab="${view}"]`).click();
        await closeTab();
        await closeTab();
        await expectState(`nothing closes on ${view} from the window`, async () => await shown() === view && await tabs() === withThread);
        await composer.click();
        await pressInPanel("w");
        await pressInPanel("w");
        await expectState(`nothing closes on ${view} from the panel view`, async () => await shown() === view && await tabs() === withThread);
    }

    const row = page.locator('[data-switcher="rightPane"] [data-tab]', { hasText: "Lookout" });
    await row.click();
    await crumb().waitFor();
    await closeTab();
    await expectState("an opened thread returns to the list", async () => await onList() && await row.count() === 0);
    await closeTab();
    await expectState("the list stays", onList);

    // Opened again from the list, which the panel's own view draws; then closed again.
    const clickInPanel = () => app.evaluate(({ webContents }) => webContents.getAllWebContents()
        .find((contents) => contents.getURL().endsWith("/panel.html"))
        .executeJavaScript(`(() => {
            const rows = [...document.querySelectorAll("button")].filter((button) => button.textContent.includes("Lookout"));
            rows[0]?.click();
            return rows.length > 0;
        })()`));
    if (!await clickInPanel()) throw new Error("The closed thread is no longer in the list.");
    await crumb().waitFor({ timeout: LONG_TIMEOUT });
    console.log("panel keys e2e: the closed thread opens again from the list");
    await closeTab();
    await expectState("the reopened thread returns to the list", onList);

    // With a click on blank sidebar, neither pane has the keyboard.
    if (!await clickInPanel()) throw new Error("The closed thread is no longer in the list.");
    await crumb().waitFor({ timeout: LONG_TIMEOUT });
    const blank = await page.evaluate(() => {
        const sidebar = document.querySelector('[data-location="sidebar"]');
        const box = sidebar.getBoundingClientRect();
        const x = box.left + box.width / 2;
        for (let y = box.bottom - 2; y > box.top; y -= 4) {
            const hit = document.elementFromPoint(x, y);
            if (hit && sidebar.contains(hit) && !hit.closest("button, a, input, [role], [tabindex]")) return { x, y };
        }
    });
    if (!blank) throw new Error("The sidebar has no blank spot to click.");
    await page.mouse.click(blank.x, blank.y);
    await closeTab();
    await expectState("an opened thread returns to the list with focus outside the panes", async () => await onList() && await row.count() === 0);
    if (!await clickInPanel()) throw new Error("The thread closed from the sidebar is no longer in the list.");
    await crumb().waitFor({ timeout: LONG_TIMEOUT });
    await closeTab();
    await expectState("it opens again and closes back to the list", onList);

    // An ordinary tab closes, and a web page's keys reach the right pane though the composer had the window.
    await page.locator('[data-location="rightPane"] .pane-launcher-button, [data-location="rightPane"] [aria-label="New tab"]').first().click();
    await page.getByRole("menuitem", { name: /Files/ }).or(page.getByRole("option", { name: /Files/ })).or(page.getByRole("button", { name: /^Files/ })).first().click();
    const files = page.locator('[data-switcher="rightPane"] [data-tab][data-container="core.files"]');
    await files.waitFor();
    await files.click();
    await closeTab();
    await expectState("an ordinary tab closes", async () => await files.count() === 0);
    // A web page has the keyboard to itself, wherever the window's focus was left.
    const site = createServer((_request, response) => response.end("<title>Crows</title><p>Crows"));
    await new Promise((resolve) => site.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${site.address().port}/crows`;
    await press(app, "K", [MODIFIER]);
    await page.locator('input[aria-label="Command palette"]').fill("Open a web page");
    await page.locator('[data-command="page.openBrowser"]').click();
    const address = page.locator('[data-placement="rightPane"] input[aria-label="Address"]');
    await address.fill(url);
    await address.press("Enter");
    await expectState("a web page is open in the right pane", () => app.evaluate(({ webContents }, wanted) => webContents.getAllWebContents()
        .some((contents) => contents.getURL() === wanted && !contents.isLoading()), url));
    const tabsWithPage = await page.locator('[data-switcher="rightPane"] [data-tab]').count();
    const centerBefore = await page.locator('[data-switcher="center"] [data-tab]').count();
    await composer.click();
    await app.evaluate(({ webContents }, { wanted, modifier }) => {
        const contents = webContents.getAllWebContents().find((candidate) => candidate.getURL() === wanted);
        for (const type of ["keyDown", "keyUp"]) contents.sendInputEvent({ type, keyCode: "w", modifiers: [modifier] });
    }, { wanted: url, modifier: MODIFIER });
    await expectState("Close Tab in a web page closes the browser tab", async () =>
        await page.locator('[data-switcher="rightPane"] [data-tab]').count() === tabsWithPage - 1
            && await page.locator('[data-switcher="center"] [data-tab]').count() === centerBefore);

    // A web page shows the sidebar's numbers too, and its Cmd+1..9 open sidebar items.
    await press(app, "K", [MODIFIER]);
    await page.locator('input[aria-label="Command palette"]').fill("Open a web page");
    await page.locator('[data-command="page.openBrowser"]').click();
    await address.fill(url);
    await address.press("Enter");
    const sendToPage = (type, keyCode, modifiers) => app.evaluate(({ webContents }, { wanted, input }) => {
        webContents.getAllWebContents().find((contents) => contents.getURL() === wanted).sendInputEvent(input);
    }, { wanted: url, input: { type, keyCode, modifiers } });
    await expectState("a web page is open again", () => app.evaluate(({ webContents }, wanted) => webContents.getAllWebContents()
        .some((contents) => contents.getURL() === wanted && !contents.isLoading()), url));
    await sendToPage("keyDown", modifierKey, [MODIFIER]);
    await expectBadges(true, "while the modifier is held in a web page");
    await sendToPage("keyUp", modifierKey, []);
    await expectBadges(false, "after release in a web page");
    const openProject = () => page.evaluate(() => document.querySelector('[data-location="center"] [aria-owns]')?.getAttribute("aria-owns"));
    const projectBefore = await openProject();
    await sendToPage("keyDown", modifierKey, [MODIFIER]);
    await expectBadges(true, "before a number in a web page");
    await sendToPage("keyDown", "2", [MODIFIER]);
    await sendToPage("keyUp", "2", [MODIFIER]);
    await expectState("a number in a web page opens that sidebar item", async () => await openProject() !== projectBefore);
    await expectBadges(true, "after a number in a web page");
    await sendToPage("keyUp", modifierKey, []);
    await expectBadges(false, "after release following the number");
    site.close();
    if (await windows() !== 1) throw new Error("Close Tab closed the window.");
    console.log("panel keys e2e passed");
} catch (error) {
    failed = true;
    console.error(error);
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
            console.log(`panel keys e2e: trial host ${hostPid} exited`);
        }
    }
}
process.exit(failed ? 1 : 0);
