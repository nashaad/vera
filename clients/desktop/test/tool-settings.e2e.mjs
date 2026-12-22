// Settings > Tools in the desktop shell: menus, saves, resets, search, and what a new session sends.
// Run with: bun run desktop:build && node clients/desktop/test/tool-settings.e2e.mjs
// TOOL_SETTINGS_EVIDENCE_DIR keeps screenshots.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

import { configureFauxHome, streamChunk, until } from "./faux-home.mjs";
import { startTrial } from "./trial.mjs";

const offered = [];
const provider = createServer((request, response) => {
    if (request.method === "GET") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: [{ id: "crow-0" }] }));
        return;
    }
    let raw = "";
    request.on("data", (part) => { raw += part; });
    request.on("end", () => {
        const body = JSON.parse(raw);
        if (body.tools !== undefined) offered.push(body.tools.map((tool) => tool.function.name));
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(streamChunk(body.model, { role: "assistant", content: "The crow counted its tools." }, "stop"));
        response.end("data: [DONE]\n\n");
    });
});

const trial = startTrial();
const configPath = join(trial.home, "config.json");
const readConfig = () => JSON.parse(readFileSync(configPath, "utf8"));
const evidence = process.env.TOOL_SETTINGS_EVIDENCE_DIR;
let page;
let failed = false;

function writeTrialConfig() {
    configureFauxHome(trial.home, provider.address().port);
    const bun = process.env.VERA_DESKTOP_BUN || execFileSync("which", ["bun"], { encoding: "utf8" }).trim();
    const server = join(trial.root, "test", "extensions", "fixtures", "mcp-reconnect-server.ts");
    writeFileSync(configPath, JSON.stringify({
        ...readConfig(),
        permission_rules: [{ name: "no-grep", when: { tool: "grep" }, then: "deny" }],
        tool_loading: { groups: { jira: "always" }, tools: { crow_call: "off" } },
        extensions: [{ path: join(trial.root, "extensions", "mcp"), enabled: true, config: { servers: {
            nest: { command: [bun, server], env: { MCP_RECONNECT_FIXTURE: trial.trialRoot, MCP_RECONNECT_LIFETIME_MS: "300000" } },
            fallen: { command: [join(trial.trialRoot, "no-such-server")] },
        } } }],
    }, null, 2));
}

const lowContrast = [];

// Runs in the page: paints both colours on a canvas, so any CSS colour form is read as sRGB.
function lowestNameContrast() {
    const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    const luminance = (colour) => {
        context.fillStyle = colour;
        context.fillRect(0, 0, 1, 1);
        const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3)
            .map((value) => value / 255)
            .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const names = [...document.querySelectorAll(".tools-share-part:not([data-waiting]) span")];
    return Math.min(...names.map((name) => {
        const pair = [luminance(getComputedStyle(name).color), luminance(getComputedStyle(name.parentElement).backgroundColor)];
        return (Math.max(...pair) + 0.05) / (Math.min(...pair) + 0.05);
    }));
}

const group = (key) => page.locator(`.tools-group[data-group="${key}"]`);
const toolRow = (name) => page.locator(`[data-tool="${name}"]`);
const menuButton = (row) => row.locator(".tools-menu-button").first();
const shot = async (name) => {
    if (evidence) await page.screenshot({ path: join(evidence, `${name}.png`) });
};

async function pick(row, label) {
    await menuButton(row).click();
    await page.locator('.tools-menu [role="menuitemradio"]', { hasText: label }).click();
}

async function openTools() {
    if (!await page.locator(".tools-list").isVisible()) {
        await page.locator('button[data-page="settings"]').click();
        await page.getByRole("button", { name: "Tools", exact: true }).click();
    }
    await page.locator(".tools-list").waitFor();
}

async function ask(text) {
    const before = offered.length;
    const composer = page.locator(".composer-input:visible").first();
    await composer.fill(text);
    await composer.press("Enter");
    await until("a request with tools", () => offered.length > before);
    return offered.at(-1);
}

async function assertColumnsLineUp() {
    const rights = await page.locator(".tools-group-row .tools-tokens").evaluateAll((cells) =>
        [...new Set(cells.map((cell) => Math.round(cell.getBoundingClientRect().right)))]);
    assert.equal(rights.length, 1, `token columns end at ${rights.join(", ")}`);
    const sideways = await page.locator(".tools-list").evaluate((list) => list.scrollWidth - list.clientWidth);
    assert.ok(sideways <= 1, `the list scrolls sideways by ${sideways}`);
}

try {
    await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
    if (evidence) mkdirSync(evidence, { recursive: true });
    writeTrialConfig();
    const app = await trial.launch();
    page = await app.firstWindow();
    await page.waitForSelector('.app[data-sessions="0"]', { timeout: 45_000 });
    await trial.waitForHost();

    await openTools();
    await group("mcp:nest").waitFor();
    assert.match(await group("mcp:fallen").innerText(), /Not connected/);
    assert.equal(await menuButton(group("mcp:fallen")).innerText(), "Always");
    await assertColumnsLineUp();
    await shot("1-default");

    // A blocked tool shows Off and cannot be changed.
    await group("files_shell").locator(".tools-toggle").click();
    assert.match(await toolRow("grep").innerText(), /Blocked by a permission rule/);
    assert.equal(await menuButton(toolRow("grep")).isDisabled(), true);

    // The keyboard opens the menu, moves in it and picks; focus comes back to the button.
    await menuButton(toolRow("list")).focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await shot("2-menu");
    await page.keyboard.press("Enter");
    await until("list saved as off", () => readConfig().tool_loading.tools?.list === "off");
    await until("list shown as off", async () => await menuButton(toolRow("list")).innerText() === "Off");
    assert.equal(await menuButton(toolRow("list")).evaluate((button) => document.activeElement === button), true, "focus left the menu button");
    assert.equal(await menuButton(group("files_shell")).innerText(), "Mixed");
    assert.match(await group("files_shell").innerText(), /1 tool set differently/);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Escape");
    assert.equal(await page.locator(".tools-list").isVisible(), true, "Escape in a menu left Settings");
    await assertColumnsLineUp();
    await shot("3-tool-changed");

    // A whole group off, and an unconnected server off.
    const order = await page.locator(".tools-group").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-group")));
    await pick(group("web"), "Off");
    await until("web saved as off", () => readConfig().tool_loading.groups?.web === "off");
    await until("web shown as off", async () => await menuButton(group("web")).innerText() === "Off");
    assert.deepEqual(await page.locator(".tools-group").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-group"))), order, "a row moved after a pick");
    await pick(group("mcp:fallen"), "Off");
    await until("the unconnected server saved as off", () => readConfig().tool_loading.groups?.["mcp:fallen"] === "off");

    // Unknown entries keep their place until removed, one at a time.
    assert.equal(await page.locator("[data-unknown]").count(), 2);
    await page.locator('[data-unknown="jira"]').scrollIntoViewIfNeeded();
    await shot("4-unknown");
    await page.locator('[data-unknown="jira"] .tools-remove').click();
    await until("jira removed", () => readConfig().tool_loading.groups?.jira === undefined);
    assert.equal(readConfig().tool_loading.tools.crow_call, "off");

    // Search opens the group that holds a match and hides the rest.
    await page.locator(".tools-search").fill("web_f");
    await toolRow("web_fetch").waitFor();
    assert.equal(await page.locator(".tools-group").count(), 1);
    await shot("5-search");
    await page.locator(".tools-search").fill("");

    // An edit made outside the app appears when the window regains focus.
    const edited = readConfig();
    edited.tool_loading.groups["mcp:nest"] = "off";
    writeFileSync(configPath, JSON.stringify(edited, null, 2));
    await until("the outside edit", async () => {
        await page.evaluate(() => window.dispatchEvent(new Event("focus")));
        return await menuButton(group("mcp:nest")).innerText() === "Off";
    });

    // Arc set to On demand moves its tokens to a striped block; Web cannot be on demand.
    const barBlock = (name) => page.locator(`.tools-share-part[aria-label^="${name}, "]`);
    await pick(group("vera.arc"), "On demand");
    await until("arc saved as on demand", () => readConfig().tool_loading.groups?.["vera.arc"] === "on_demand");
    await page.locator('.tools-share-part[data-waiting][aria-label^="Arc, "]').waitFor();
    await barBlock("Loading tools").waitFor();
    assert.match(await group("vera.arc").innerText(), /Loaded when needed, about/);
    await menuButton(group("web")).click();
    assert.deepEqual(await page.locator('.tools-menu [role="menuitemradio"]').evaluateAll((items) => items.map((item) => item.textContent.replace("✓", "").trim())), ["Always", "Off"]);
    await page.keyboard.press("Escape");
    await assertColumnsLineUp();

    // A focused block names its group and lights its row; Escape on the tip stays in Settings.
    await barBlock("Arc").focus();
    assert.match(await page.locator(".tools-share-foot").innerText(), /^Arc, \d+ tools, about .* tokens when loaded/);
    assert.equal(await group("vera.arc").getAttribute("data-highlighted"), "");
    await shot("5-on-demand");
    await page.locator(".tools-tip-button").focus();
    const tip = await page.locator(".tools-tip").boundingBox();
    const view = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
    assert.ok(tip.x >= 0 && tip.y >= 0 && tip.x + tip.width <= view.width && tip.y + tip.height <= view.height, "the tip leaves the window");
    await page.locator(".tools-tip-button").hover();
    await page.mouse.move(0, 0);
    assert.equal(await page.locator(".tools-tip").count(), 1, "the tip closed while its button had focus");
    await shot("5-tip");
    await page.keyboard.press("Escape");
    assert.equal(await page.locator(".tools-tip").count(), 0);
    assert.equal(await page.locator(".tools-list").isVisible(), true, "Escape on the tip left Settings");

    // A new session sends only what is on.
    await page.locator('button[data-page="settings"]').click().catch(() => {});
    await page.getByRole("button", { name: /New chat/i }).first().click();
    const first = await ask("Count the tools.");
    // web_search is in its own group, which stayed on.
    for (const name of ["read", "web_search"]) assert.ok(first.includes(name), `${name} is missing`);
    for (const name of first) assert.ok(!/^(list$|grep$|web_(?!search$))/.test(name) && !name.includes("echo"), `${name} was sent although it is off`);

    for (const name of ["load_tools", "call_tool"]) assert.ok(first.includes(name), `${name} is missing`);
    assert.ok(!first.some((name) => name.startsWith("arc_")), "an on-demand arc tool was listed");

    // Reset clears the group and its tools; the open session keeps what it started with.
    await openTools();
    await group("files_shell").locator(".tools-group-row .tools-reset").click();
    await until("files reset", () => readConfig().tool_loading.tools?.list === undefined);
    await group("web").locator(".tools-group-row .tools-reset").click();
    await until("web reset", () => readConfig().tool_loading.groups?.web === undefined);
    await page.locator("[data-session]").first().waitFor({ state: "attached" });
    await shot("6-after-reset");

    await page.getByRole("button", { name: "Appearance", exact: true }).click();
    await page.locator('[data-theme-card="light"]').click();
    await until("the light theme", () => page.evaluate(() => document.documentElement.getAttribute("data-theme") === "light"));
    await openTools();
    await group("files_shell").waitFor();
    await barBlock("Arc").hover();
    await shot("7-light");
    // Names in the bar are readable on their blocks in every theme.
    await page.mouse.move(0, 0);
    const themes = readdirSync(join(trial.root, "clients/ui/src/theme/themes")).filter((file) => file.endsWith(".json")).map((file) => file.slice(0, -5));
    for (const theme of themes) {
        await page.getByRole("button", { name: "Appearance", exact: true }).click();
        const card = page.locator(`[data-theme-card="${theme}"]`);
        if (await card.count() === 0) { console.log(`No card for the theme ${theme}`); continue; }
        await card.click();
        await until(theme, () => page.evaluate((id) => document.documentElement.getAttribute("data-theme") === id, theme));
        await openTools();
        await barBlock("Arc").waitFor();
        await page.waitForTimeout(400);
        const worst = await page.evaluate(lowestNameContrast);
        console.log(`${theme}: lowest name contrast ${worst.toFixed(2)}`);
        lowContrast.push(...(worst < 4.5 ? [theme] : []));
        if (/contrast|^dark$/.test(theme)) await shot(`8-${theme}`);
    }
    assert.deepEqual(lowContrast, []);

    // At the smallest window every row still fits its list.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(720, 560));
    await page.waitForTimeout(400);
    await shot("9-narrow");
    const misplaced = await page.evaluate(() => {
        const list = document.querySelector(".tools-list").getBoundingClientRect();
        const overlaps = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
        return [...document.querySelectorAll(".tools-list .tools-row")].filter((row) => {
            const boxes = [...row.querySelectorAll(".tools-name, .tools-tool-name, .tools-subtitle, .tools-count, .tools-tokens, .tools-unconnected, .tools-reset, .tools-menu-button")]
                .map((item) => item.getBoundingClientRect())
                .filter((box) => box.width > 0 && box.height > 0);
            return boxes.some((box, index) => box.right > list.right + 1 || boxes.slice(index + 1).some((other) => overlaps(box, other)));
        }).map((row) => row.textContent);
    });
    assert.deepEqual(misplaced, []);
    const narrowMenu = menuButton(group("vera.arc"));
    await narrowMenu.click();
    const button = await narrowMenu.boundingBox();
    const menu = await page.locator(".tools-menu").boundingBox();
    assert.ok(Math.abs(menu.y - (button.y + button.height)) < 20 && menu.x + menu.width <= 720, "the menu opened away from its button");
    await shot("9-narrow-menu");
    console.log(`Tools sent by the new session: ${first.join(", ")}`);
    console.log("Settings > Tools passed.");
} catch (error) {
    failed = true;
    console.error(error);
    if (evidence && page !== undefined) await page.screenshot({ path: join(evidence, "failure.png") }).catch(() => {});
} finally {
    await trial.cleanup();
    provider.close();
}
process.exit(failed ? 1 : 0);
