import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

import { configureFauxHome, streamChunk, until } from "./faux-home.mjs";
import { closeApp, startTrial } from "./trial.mjs";

const DESCRIPTION = "Count the doubloons in the hold";
const REPLY = "The crow watches the reef.";
let spawned = false;

const provider = createServer ( (request, response) => {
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
            response.end(JSON.stringify({ id: "reply", model: body.model, choices: [{ index: 0, message: { role: "assistant", content: "Crow" }, finish_reason: "stop" }], usage }));
            return;
        }
        response.writeHead(200, { "content-type": "text/event-stream" });
        const messages = body.messages ?? [];
        if (!spawned && JSON.stringify(messages).includes("Hello crow") && messages.at(-1)?.role === "user") {
            spawned = true;
            const call = { index: 0, id: "call-1", type: "function", function: { name: "async_subagent", arguments: JSON.stringify({ description: DESCRIPTION }) } };
            response.write(streamChunk(body.model, { role: "assistant", tool_calls: [call] }, "tool_calls"));
        } else {
            response.write(streamChunk(body.model, { role: "assistant", content: REPLY }, "stop"));
        }
        response.end("data: [DONE]\n\n");
    });
});

const renderer = readFileSync(new URL("../dist/renderer/main.js", import.meta.url), "utf8");
const emojiChunk = /import\("\.\/chunks\/(data-[a-z0-9]+\.js)"\)/.exec(renderer)?.[1];
if (emojiChunk === undefined) throw new Error("The desktop bundle has no separate emoji dataset chunk.");
const trial = startTrial();
let page;
let failed = false;

function row(id) {
    return page.locator(`.session-row[data-session="${id}"]`);
}

async function menu(id, context = false) {
    const item = page.locator(`.session-item:has(.session-row[data-session="${id}"])`);
    if (context) {
        await row(id).click({ button: "right" });
    } else {
        await item.hover();
        await item.locator(".session-more").click();
    }
}

async function changeIcon(id, context = false) {
    await menu(id, context);
    await page.getByRole("menuitem", { name: /change icon/i }).click();
    await page.getByRole("textbox", { name: /filter/i }).waitFor();
}

async function iconValue(locator) {
    const icon = locator.locator("[data-session-icon]").first();
    await icon.waitFor();
    return {
        kind: await icon.getAttribute("data-session-icon"),
        glyph: await icon.getAttribute("data-glyph"),
        color: await icon.getAttribute("data-color"),
        emoji: await icon.getAttribute("data-emoji"),
    };
}

async function sameIcon(label, left, right) {
    await until(label, async () => {
        const a = await iconValue(left).catch(() => null);
        const b = await iconValue(right).catch(() => null);
        return a !== null && b !== null && JSON.stringify(a) === JSON.stringify(b);
    }, 15_000);
}

try {
    await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
    configureFauxHome(trial.home, provider.address().port, "auto");
    const configPath = join(trial.home, "config.json");
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    config.model_assignments.subagents = { ...config.model_assignments.compaction, allow_self: true };
    writeFileSync(configPath, JSON.stringify(config, null, 2));
    const desktopHome = join(trial.home, "machine", "desktop");
    mkdirSync(desktopHome, { recursive: true });
    writeFileSync(join(desktopHome, "session-tags.json"), JSON.stringify({ sessions: {}, order: [], recent: [{ kind: "emoji", emoji: "🫫" }] }));
    const folder = join(trial.home, "..", "work");
    mkdirSync(folder, { recursive: true });

    let app = await trial.launch();
    await app.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, folder);
    page = await app.firstWindow();
    const scripts = new Set();
    const debuggerSession = await page.context().newCDPSession(page);
    debuggerSession.on("Debugger.scriptParsed", ({ url }) => scripts.add(url));
    await debuggerSession.send("Debugger.enable");
    await page.waitForSelector('.app[data-sessions="0"]', { timeout: 45_000 });
    await trial.waitForHost();
    const input = page.locator(".home-composer .composer-input");
    await input.fill("Hello crow");
    await page.getByRole("button", { name: /No folder/ }).click();
    await page.getByRole("menuitem", { name: /Open folder/ }).click();
    await page.waitForSelector('.context-chips .chip-label:text-is("work")');
    await input.press("Enter");
    await page.waitForSelector('[data-session][data-phase="attached"]', { timeout: 45_000 });
    await page.locator(".subagent-card").waitFor({ timeout: 45_000 });
    const parentId = await page.locator(".transcript-scroll").getAttribute("data-session");
    const family = page.locator(`.session-item:has(.session-row[data-session="${parentId}"])`);
    const fold = family.locator(".session-fold");
    await fold.waitFor({ timeout: 45_000 });
    if (await fold.getAttribute("aria-expanded") === "false") await fold.click();
    const child = page.locator('.session-row[data-nested="true"]');
    await child.waitFor({ timeout: 45_000 });
    const childId = await child.getAttribute("data-session");

    await page.locator("[data-session-menu]").click();
    await page.locator(".menu-item", { hasText: "Subagents" }).first().click();
    const subagent = page.locator('[data-location="rightPane"] .subagents-row').filter({ hasText: DESCRIPTION });
    await subagent.waitFor({ timeout: 45_000 });
    await sameIcon("generated icons to match", row(childId), subagent);
    const generated = await iconValue(row(childId));
    if (generated.kind !== "glyph" || !generated.glyph || !generated.color) throw new Error(`Invalid generated icon: ${JSON.stringify(generated)}`);

    const loadedEmojiChunk = () => [...scripts].some((url) => url.endsWith(emojiChunk));
    if (loadedEmojiChunk()) throw new Error("The emoji dataset loaded before the picker opened.");
    await page.evaluate(() => {
        const metrics = { start: 0, end: 0, calls: 0 };
        window.__rowtagsEmojiProbe = metrics;
        for (const method of ["getImageData", "measureText"]) {
            const original = CanvasRenderingContext2D.prototype[method];
            CanvasRenderingContext2D.prototype[method] = function (...args) {
                const tracked = this.canvas.width === 64 && this.canvas.height === 64;
                if (tracked && metrics.calls++ === 0) metrics.start = performance.now();
                const result = original.apply(this, args);
                if (tracked) metrics.end = performance.now();
                return result;
            };
        }
    });
    await menu(parentId);
    await page.getByRole("menuitem", { name: /^color$/i }).click();
    await page.getByRole("menuitemcheckbox", { name: /^red$/i }).click();
    await until("red row label", async () => /red/i.test(await row(parentId).getAttribute("aria-label") ?? ""));
    await row(parentId).locator('.session-tag-dot[data-color="red"]').waitFor({ state: "visible" });
    await changeIcon(parentId, true);
    await until("lazy emoji dataset", loadedEmojiChunk, 15_000);
    const filter = page.getByRole("textbox", { name: /filter icons/i });
    if (!(await filter.evaluate((element) => document.activeElement === element))) throw new Error("Filter did not receive focus.");
    await page.getByRole("button", { name: "grinning face with big eyes", exact: true }).waitFor();
    const probe = await page.evaluate(() => window.__rowtagsEmojiProbe);
    if (probe.calls === 0) throw new Error("The emoji support check did not run.");
    console.log(`Emoji support check: ${(probe.end - probe.start).toFixed(1)} ms, ${probe.calls} canvas calls`);
    await page.getByRole("button", { name: "Recent 🫫", exact: true }).waitFor();
    const coverage = await page.evaluate(() => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 48;
        const context = canvas.getContext("2d", { willReadFrequently: true });
        context.font = getComputedStyle(document.querySelector(".session-icon-picker")).font;
        context.textBaseline = "top";
        const draw = (value) => {
            context.clearRect(0, 0, 48, 48);
            context.fillText(value, 0, 0);
            return context.getImageData(0, 0, 48, 48).data;
        };
        const reference = draw("\u{10ffff}");
        const missing = (value) => draw(value).every((byte, index) => byte === reference[index]);
        const combined = (value) => context.measureText(value).width < context.measureText(value.replaceAll("\u200d", "")).width;
        return {
            missing: Object.fromEntries(["🫫", "🫪"].map((value) => [value, missing(value)])),
            brokenChain: combined("🙂‍↔️") && !missing("🙂‍↔️") && combined("⛓️‍💥"),
        };
    });
    await filter.fill("cracking face");
    const cracking = page.locator('.session-icon-picker button[data-icon][aria-label="cracking face"]');
    await until("platform-filtered emoji search", async () => (await cracking.count()) === (coverage.missing["🫫"] ? 0 : 1));
    await page.getByRole("button", { name: "Recent 🫫", exact: true }).waitFor();
    await filter.fill("broken chain");
    const brokenChain = page.locator('.session-icon-picker button[data-icon][aria-label="broken chain"]');
    await until("platform-filtered joined sequence", async () => (await brokenChain.count()) === (coverage.brokenChain ? 1 : 0));
    await filter.fill("🫫");
    const entered = page.getByRole("button", { name: "Use 🫫", exact: true });
    await until("platform-filtered entered emoji", async () => (await entered.count()) === (coverage.missing["🫫"] ? 0 : 1));
    await page.getByRole("combobox", { name: "Skin tone" }).selectOption("1");
    await filter.fill("people with bunny ears");
    const bunny = page.locator('.session-icon-picker button[data-icon][aria-label="people with bunny ears"]');
    await bunny.waitFor();
    if (await bunny.textContent() !== (coverage.missing["🫪"] ? "👯" : "👯🏻")) throw new Error("An unsupported skin tone was shown.");
    await filter.fill("");
    const firstProbeCalls = (await page.evaluate(() => window.__rowtagsEmojiProbe)).calls;
    await page.getByRole("tab", { name: "Icons" }).click();
    const glyphChoices = page.locator(".session-icon-picker section").filter({ has: page.getByRole("heading", { name: "Icons", exact: true }) }).locator("button[data-icon]");
    await until("44 icon choices", async () => await glyphChoices.count() === 44);
    const glyphNames = await glyphChoices.evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label")));
    for (const removed of ["Orbit", "Ripple", "Radar", "Wheel"]) {
        if (glyphNames.includes(removed)) throw new Error(`Removed glyph ${removed} is still offered.`);
    }
    await page.getByRole("button", { name: "Shuffle" }).click();
    await until("shuffled glyph", async () => (await iconValue(row(parentId)).catch(() => null))?.kind === "glyph");
    await changeIcon(parentId, true);
    await page.getByRole("button", { name: "grinning face with big eyes", exact: true }).waitFor();
    if ((await page.evaluate(() => window.__rowtagsEmojiProbe.calls)) !== firstProbeCalls) throw new Error("Emoji support was checked again after reopening the picker.");
    await page.getByRole("tab", { name: "Icons" }).click();
    await page.getByRole("heading", { name: "Recent" }).waitFor();
    await page.getByRole("combobox", { name: "Icon color" }).selectOption("green");
    await filter.fill("a");
    await filter.press("ArrowDown");
    const firstChoice = await page.locator('.session-icon-picker button[data-icon]:focus').getAttribute("aria-label");
    await page.keyboard.press("ArrowRight");
    const focusedChoice = page.locator('.session-icon-picker button[data-icon]:focus');
    if (await focusedChoice.getAttribute("aria-label") === firstChoice) throw new Error("ArrowRight did not move between icons.");
    const selectedGlyph = await iconValue(focusedChoice);
    if (selectedGlyph.color !== "green") throw new Error("The icon color was not applied.");
    await page.keyboard.press("Enter");
    await until("selected glyph on parent", async () => JSON.stringify(await iconValue(row(parentId)).catch(() => null)) === JSON.stringify(selectedGlyph));

    await changeIcon(childId);
    await page.getByRole("tab", { name: "Emoji" }).click();
    const emojiFilter = page.getByRole("textbox", { name: /filter icons/i });
    await page.getByRole("combobox", { name: "Skin tone" }).selectOption("5");
    await emojiFilter.fill("good");
    const thumbsUp = page.locator('.session-icon-picker button[data-icon][aria-label="thumbs up"]');
    await thumbsUp.waitFor();
    if ((await thumbsUp.textContent()) !== "👍🏿") throw new Error("Skin tone or keyword filtering failed.");
    await emojiFilter.fill("parrot");
    const emojiChoice = page.locator('.session-icon-picker button[data-icon]').filter({ hasText: "🦜" }).first();
    await emojiChoice.waitFor();
    const selectedEmoji = { kind: "emoji", glyph: null, color: null, emoji: "🦜" };
    await emojiChoice.click();
    await sameIcon("emoji override in sidebar and Subagents", row(childId), subagent);
    if (JSON.stringify(await iconValue(row(childId))) !== JSON.stringify(selectedEmoji)) throw new Error("The chosen emoji was not applied.");
    await page.getByRole("button", { name: "Devices", exact: true }).click();
    await page.locator('button[data-device="local"]').click();
    const deviceRow = page.locator(`button.list-row[data-session="${childId}"]`);
    await sameIcon("device summary matches the subagent", row(childId), deviceRow);

    await menu(parentId, true);
    await page.getByRole("menuitem", { name: "Rename…" }).click();
    const name = page.getByRole("textbox", { name: "Session name" });
    await name.fill("Crow roost review");
    await name.press("Enter");
    await until("renamed row", async () => (await row(parentId).locator(".session-name").innerText()) === "Crow roost review");
    if (JSON.stringify(await iconValue(row(parentId))) !== JSON.stringify(selectedGlyph)) throw new Error("Rename removed the glyph.");

    await closeApp(app);
    app = await trial.launch();
    page = await app.firstWindow();
    await row(parentId).waitFor({ timeout: 45_000 });
    await until("persisted color", async () => /red/i.test(await row(parentId).getAttribute("aria-label") ?? ""));
    await row(parentId).locator('.session-tag-dot[data-color="red"]').waitFor({ state: "visible" });
    if (JSON.stringify(await iconValue(row(parentId))) !== JSON.stringify(selectedGlyph)) throw new Error("The glyph did not survive restart.");
    const restoredFamily = page.locator(`.session-item:has(.session-row[data-session="${parentId}"])`);
    const restoredFold = restoredFamily.locator(".session-fold");
    await restoredFold.waitFor({ timeout: 45_000 });
    if (await restoredFold.getAttribute("aria-expanded") === "false") await restoredFold.click();
    await row(childId).waitFor({ timeout: 45_000 });
    if (JSON.stringify(await iconValue(row(childId))) !== JSON.stringify(selectedEmoji)) throw new Error("The emoji did not survive restart.");
    await row(parentId).click();
    await page.locator("[data-session-menu]").click();
    await page.locator(".menu-item", { hasText: "Subagents" }).first().click();
    const restoredSubagent = page.locator('[data-location="rightPane"] .subagents-row').filter({ hasText: DESCRIPTION });
    await restoredSubagent.waitFor({ timeout: 45_000 });
    await sameIcon("persisted override in Subagents", row(childId), restoredSubagent);
    await changeIcon(childId, true);
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    await until("generated icon restored", async () => JSON.stringify(await iconValue(row(childId)).catch(() => null)) === JSON.stringify(generated));
    await sameIcon("restored generated icons match", row(childId), restoredSubagent);

    await menu(parentId);
    await page.getByRole("menuitem", { name: "Clone Session" }).click();
    await until("cloned session", async () => {
        const active = await page.locator('.session-row[data-active="true"]').getAttribute("data-session").catch(() => null);
        return active !== null && active !== parentId && active !== childId;
    }, 30_000);
    const clone = page.locator('.session-row[data-active="true"]');
    if (/red/i.test(await clone.getAttribute("aria-label") ?? "")) throw new Error("The clone inherited the row color.");
    if (await clone.locator(".session-tag-dot").count() !== 0) throw new Error("The clone inherited the color dot.");
    if (await clone.locator("[data-session-icon]").count() !== 0) throw new Error("The clone inherited the row icon.");
    console.log("session tags e2e passed");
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
