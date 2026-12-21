import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

import { markDesktopExtensionStoreMigrated } from "./extension-fixtures.mjs";
import { MODIFIER, press, startTrial, waitForServedPages } from "./trial.mjs";

const trial = startTrial();
const output = process.env.VERA_THEME_SCREENSHOT || join(trial.home, "notes-themes.png");
const themes = ["dark", "light", "high-contrast", "gruvbox-light-hard", "windows-31", "imported:pirate-crow"];
const pages = [
    { name: "Notes", path: "/x/vera.notes/notes" },
    { name: "Usage", path: "/usage" },
    { name: "Artifacts", path: "/x/vera.artifacts/artifacts" },
];
const shots = [];
let page;
let app;

async function until(label, check, timeout = 15000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        if (await check()) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`Timed out waiting for ${label}`);
}

async function rootStyle(target) {
    return target.evaluate(() => {
        const root = document.documentElement;
        const style = getComputedStyle(root);
        return {
            surface: style.getPropertyValue("--vera-surface").trim(),
            text: style.getPropertyValue("--vera-text").trim(),
            font: style.getPropertyValue("--vera-font-size").trim(),
            scheme: style.colorScheme,
            density: root.getAttribute("data-density"),
            motion: root.getAttribute("data-reduce-motion"),
        };
    });
}

async function frameFor(selector) {
    const element = page.locator(selector).first();
    await element.waitFor({ timeout: 30000 });
    let frame;
    await until(`frame ${selector}`, async () => {
        const handle = await element.elementHandle();
        frame = await handle?.contentFrame();
        return frame !== null && frame !== undefined && frame.url().startsWith("http");
    });
    return { element, frame };
}

async function sameTheme(frame, label) {
    let expected;
    let actual;
    await until(label, async () => {
        expected = await rootStyle(page);
        actual = await rootStyle(frame).catch(() => null);
        return actual !== null && expected.surface !== "" && expected.text !== ""
            && actual.surface === expected.surface && actual.text === expected.text
            && actual.scheme === expected.scheme && actual.density === expected.density
            && actual.motion === expected.motion && actual.font === expected.font;
    });
    assert.deepEqual(actual, expected, label);
}

async function openSidebar(item) {
    await page.locator(`[data-extension-page="${item.path}"]`).click({ timeout: 30000 });
    return frameFor('main[data-page="extension"] iframe.browser-frame:visible');
}

async function openPane(item) {
    await page.locator('[data-page="home"]').first().click();
    if (item.name === "Usage") {
        await press(app, "K", [MODIFIER]);
        const input = page.getByRole("textbox", { name: "Command palette" });
        await input.fill("Usage");
        await page.locator('[data-command="page.usage"]').click();
        return frameFor('[data-location="rightPane"] iframe[title="Usage"]:visible');
    }
    if (await page.locator('[data-location="rightPane"]').count() === 0) await press(app, "B", [MODIFIER, "alt"]);
    const tile = page.locator(`[data-pane-tile="page:${item.path}"]`);
    if (await tile.isVisible().catch(() => false)) await tile.click();
    else {
        const tab = page.locator(`[data-switcher="rightPane"] [data-tab][data-container="page:${item.path}"]`).first();
        if (await tab.isVisible().catch(() => false)) await tab.click();
        else {
            await page.locator("[data-pane-launcher]").click();
            await page.locator(`[data-pane-option="page:${item.path}"]`).click();
        }
    }
    return frameFor('[data-location="rightPane"] iframe.browser-frame:visible');
}

async function choose(name) {
    const id = name === "high-contrast" ? "theme.highContrast" : name.startsWith("imported:") ? `theme.imported.${name.slice(9)}` : `theme.${name}`;
    const started = performance.now();
    await app.evaluate(({ Menu }, command) => {
        const item = Menu.getApplicationMenu().getMenuItemById(command);
        if (!item) throw new Error(`Missing menu item ${command}`);
        item.click();
    }, id);
    await page.waitForFunction((value) => document.documentElement.getAttribute("data-theme") === value, name);
    return started;
}

async function appearance() {
    await press(app, "K", [MODIFIER]);
    const input = page.getByRole("textbox", { name: "Command palette" });
    await input.fill("settings");
    await page.locator('[data-command="go.settings"]').waitFor();
    await input.press("Enter");
    await page.locator('main[data-page="settings"]').waitFor();
    await page.locator(".rail-row", { hasText: "Appearance" }).click();
}

try {
    markDesktopExtensionStoreMigrated(trial.home);
    const fixture = join(trial.trialRoot, "pirate-crow.json");
    writeFileSync(fixture, JSON.stringify({ name: "Pirate Crow", type: "dark", colors: { "editor.background": "#10131a", "sideBar.background": "#0c0f15", foreground: "#d7dae0", "button.background": "#c9a227" } }));
    app = await trial.launch();
    page = await app.firstWindow();
    await page.waitForSelector(".app[data-sessions]", { timeout: 45000 });
    await trial.waitForHost();
    await waitForServedPages(page, app);
    await page.context().addInitScript(() => {
        if (window === window.top) return;
        window.firstVisibleTheme = null;
        const sample = (time) => {
            const root = document.documentElement;
            const body = document.body;
            if (root && body && body.children.length && getComputedStyle(root).visibility === "visible" && getComputedStyle(body).visibility === "visible") {
                const style = getComputedStyle(root);
                window.firstVisibleTheme = {
                    time, surface: style.getPropertyValue("--vera-surface").trim(),
                    text: style.getPropertyValue("--vera-text").trim(),
                    font: style.getPropertyValue("--vera-font-size").trim(),
                    scheme: style.colorScheme, density: root.getAttribute("data-density"),
                    motion: root.getAttribute("data-reduce-motion"),
                    pending: root.hasAttribute("data-theme-pending"),
                };
                return;
            }
            requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
    });
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, fixture);
    await appearance();
    await page.locator('[data-extension-command="vera.vscode-theme-import.import"]').click();
    await page.locator('[data-import-ok="true"]').waitFor({ timeout: 30000 });
    await page.waitForFunction(() => document.documentElement.getAttribute("data-theme") === "imported:pirate-crow");

    for (const system of ["light", "dark"]) {
        await page.emulateMedia({ colorScheme: system });
        for (const placement of ["sidebar", "pane"]) {
            for (const item of pages) {
                if (placement === "sidebar" && item.name === "Usage") continue;
                const { element, frame } = placement === "sidebar" ? await openSidebar(item) : await openPane(item);
                await frame.evaluate(() => {
                    window.themeMessageCount = 0;
                    if (!window.themeMessageCounterInstalled) {
                        window.themeMessageCounterInstalled = true;
                        window.addEventListener("message", (event) => {
                            if (event.data?.channel === "vera-page-server-theme-v1") window.themeMessageCount += 1;
                        });
                    }
                });
                for (const theme of themes) {
                    await frame.evaluate(() => { window.themeMessageCount = 0; });
                    const started = await choose(theme);
                    await sameTheme(frame, `${system} ${placement} ${item.name} ${theme}`);
                    const switchToMatchMs = performance.now() - started;
                    await page.waitForTimeout(100);
                    const messages = await frame.evaluate(() => window.themeMessageCount);
                    assert.equal(messages, 1, `${system} ${placement} ${item.name} ${theme} messages`);
                    console.log(JSON.stringify({ system, placement, page: item.name, theme, switchToMatchMs, messages }));
                    if (system === "light" && placement === "sidebar" && item.name === "Notes") {
                        shots.push({ name: theme, data: await element.screenshot({ animations: "disabled" }) });
                    }
                }
            }
        }
    }

    async function firstVisible(frame, label, expected) {
        await until(`first visible ${label}`, async () => Boolean(await frame.evaluate(() => window.firstVisibleTheme).catch(() => null)));
        const sample = await frame.evaluate(() => window.firstVisibleTheme);
        const { time, pending, ...actual } = sample;
        console.log(JSON.stringify({ firstVisible: label, timeMs: time, pending, actual, expected }));
        assert.deepEqual(actual, expected, label);
        assert.equal(pending, false, label);
    }

    for (const [system, theme] of [["light", "dark"], ["dark", "light"]]) {
        await page.emulateMedia({ colorScheme: system });
        await choose(theme);
        await page.locator('[data-page="home"]').first().click();
        const expected = await rootStyle(page);
        let opened = await openSidebar(pages[0]);
        await firstVisible(opened.frame, `${system} system ${theme} desktop open`, expected);
        await opened.frame.evaluate(() => { document.documentElement.dataset.reloadProof = "before"; });
        await page.locator('main[data-page="extension"] button[data-page-reload]').click();
        opened = await frameFor('main[data-page="extension"] iframe.browser-frame:visible');
        await until("first paint reload navigation", async () => await opened.frame.evaluate(() => document.documentElement.dataset.reloadProof !== "before").catch(() => false));
        await firstVisible(opened.frame, `${system} system ${theme} desktop reload`, expected);
        await opened.frame.evaluate(() => { document.documentElement.dataset.reloadProof = "before"; location.reload(); });
        opened = await frameFor('main[data-page="extension"] iframe.browser-frame:visible');
        await until("direct reload navigation", async () => await opened.frame.evaluate(() => document.documentElement.dataset.reloadProof !== "before").catch(() => false));
        await firstVisible(opened.frame, `${system} system ${theme} direct iframe reload`, expected);
    }

    await openPane(pages[0]);
    await openPane(pages[2]);
    await choose("dark");
    const reshown = await openPane(pages[0]);
    await sameTheme(reshown.frame, "hidden pane reshow latest theme");
    console.log(JSON.stringify({ hiddenReshow: "matched", theme: "dark", page: "Notes" }));

    const standaloneUrl = reshown.frame.url();
    const standaloneId = await app.evaluate(({ BrowserWindow }, url) => {
        const window = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, nodeIntegration: false } });
        void window.loadURL(url);
        return window.id;
    }, standaloneUrl);
    try {
        await until("standalone window", async () => app.context().pages().length > 1);
        const standalone = app.context().pages().find((candidate) => candidate !== page);
        assert.ok(standalone);
        for (const system of ["light", "dark"]) {
            await standalone.emulateMedia({ colorScheme: system });
            await standalone.goto(standaloneUrl);
            await standalone.waitForSelector("body", { state: "visible" });
            await standalone.waitForTimeout(400);
            const style = await rootStyle(standalone);
            assert.equal(style.scheme, system);
            assert.ok(style.surface && style.text);
            const state = await standalone.evaluate(() => ({ pending: document.documentElement.hasAttribute("data-theme-pending"), content: document.body.innerText.trim().slice(0, 120), hasDesktop: Boolean(window.veraDesktop) }));
            assert.equal(state.pending, false);
            assert.equal(state.hasDesktop, false);
            assert.ok(state.content);
            console.log(JSON.stringify({ standalone: system, style, ...state }));
        }
    } finally {
        await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.close(), standaloneId);
    }

    async function idleMessages(label) {
        const frames = [];
        for (const element of await page.locator('iframe.browser-frame:visible').all()) {
            const frame = await (await element.elementHandle())?.contentFrame();
            if (!frame || !frame.url().startsWith("http")) continue;
            await frame.evaluate(() => {
                window.idleThemeMessages = 0;
                if (!window.idleThemeCounterInstalled) {
                    window.idleThemeCounterInstalled = true;
                    window.addEventListener("message", (event) => {
                        if (event.data?.channel === "vera-page-server-theme-v1") window.idleThemeMessages += 1;
                    });
                }
            });
            frames.push(frame);
        }
        const measureCpu = process.env.VERA_THEME_IDLE_METRICS === "1";
        if (measureCpu) await app.evaluate(({ app: electronApp }) => electronApp.getAppMetrics());
        await page.waitForTimeout(1000);
        const counts = await Promise.all(frames.map((frame) => frame.evaluate(() => window.idleThemeMessages)));
        assert.ok(counts.every((count) => count === 0), `${label} idle messages`);
        const metrics = measureCpu ? await app.evaluate(({ app: electronApp }) => electronApp.getAppMetrics().filter((metric) => metric.type === "Tab").map((metric) => ({ pid: metric.pid, cpu: metric.cpu, memory: metric.memory }))) : null;
        console.log(JSON.stringify({ idle: label, visibleFrames: frames.length, observationMs: 1000, messages: counts, rendererMetrics: metrics }));
    }
    await page.locator('[data-page="home"]').first().click();
    const paneToggle = page.getByRole("banner").locator('[data-header-toggle="rightPane"]');
    if (await page.locator('[data-location="rightPane"]:visible').count()) await paneToggle.click();
    await idleMessages("no page server");
    await openSidebar(pages[0]);
    await idleMessages("one page server");
    await paneToggle.click();
    await page.waitForTimeout(500);
    await idleMessages("sidebar and pane");

    await appearance();
    await page.getByRole("group", { name: "Text size" }).getByRole("button").last().click();
    await page.getByRole("group", { name: "Density" }).getByRole("button").first().click();
    await page.getByRole("switch", { name: "Reduce motion" }).click();
    let current = await openSidebar(pages[0]);
    await sameTheme(current.frame, "appearance");
    await current.frame.evaluate(() => { document.documentElement.dataset.reloadProof = "before"; });
    await page.locator('main[data-page="extension"] button[data-page-reload]').click();
    current = await frameFor('main[data-page="extension"] iframe.browser-frame:visible');
    await until("reload navigation", async () => await current.frame.evaluate(() => document.documentElement.dataset.reloadProof !== "before").catch(() => false));
    await sameTheme(current.frame, "reload");
    await current.frame.evaluate(() => { document.documentElement.dataset.reconnectProof = "before"; });
    await page.evaluate(() => {
        window.reconnectEvents = [];
        window.stopReconnectEvents = window.veraDesktop.onEvent((event) => {
            if (event.type === "phase" || event.type === "ready") window.reconnectEvents.push({ type: event.type, phase: event.phase });
        });
        window.veraDesktop.reconnect();
    });
    await until("fresh reconnect ready", async () => await page.evaluate(() => window.reconnectEvents.some((event) => event.type === "ready")), 45000);
    const reconnectEvents = await page.evaluate(() => { window.stopReconnectEvents(); return window.reconnectEvents; });
    assert.ok(reconnectEvents.some((event) => event.type === "phase" && event.phase === "starting"));
    await waitForServedPages(page, app);
    current = await openSidebar(pages[0]);
    await until("new reconnect frame", async () => await current.frame.evaluate(() => document.documentElement.dataset.reconnectProof !== "before").catch(() => false));
    await sameTheme(current.frame, "reconnected frame");
    await firstVisible(current.frame, "reconnected frame", await rootStyle(page));
    console.log(JSON.stringify({ reconnect: "fresh boot and frame", events: reconnectEvents, hostPid: trial.hostPid() }));

    assert.equal(shots.length, themes.length);
    const require = createRequire(join(trial.root, "package.json"));
    const sharp = require("sharp");
    const width = 480;
    const height = 310;
    const composites = [];
    for (let i = 0; i < shots.length; i += 1) {
        const left = (i % 3) * width;
        const top = Math.floor(i / 3) * height;
        const label = `<svg width="480" height="32"><rect width="100%" height="100%" fill="#20242b"/><text x="10" y="22" fill="white" font-size="16">${shots[i].name}</text></svg>`;
        composites.push({ input: Buffer.from(label), left, top });
        composites.push({ input: await sharp(shots[i].data).resize(width, height - 32, { fit: "contain", background: "#111" }).png().toBuffer(), left, top: top + 32 });
    }
    mkdirSync(dirname(output), { recursive: true });
    await sharp({ create: { width: width * 3, height: height * 2, channels: 4, background: "#111" } }).composite(composites).png().toFile(output);
    console.log(`Stitched Notes screenshots: ${output}`);
} finally {
    const appPid = app?.process()?.pid;
    const hostPid = trial.hostPid();
    await trial.cleanup();
    for (const pid of [appPid, hostPid].filter(Boolean)) {
        let alive = true;
        try { process.kill(pid, 0); } catch (error) { if (error.code === "ESRCH") alive = false; else throw error; }
        assert.equal(alive, false, `trial process ${pid} remains alive`);
    }
    console.log(JSON.stringify({ cleanup: "verified", appPid, hostPid, trialRoot: trial.trialRoot }));
}
