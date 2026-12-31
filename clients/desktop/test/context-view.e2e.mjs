import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { basename, join } from "node:path";
import sharp from "sharp";

import { configureFauxHome, streamChunk, until } from "./faux-home.mjs";
import { startTrial } from "./trial.mjs";
import { chooseAddRow } from "./add-menu.mjs";

let providerRequests = 0;
const flockPrompts = [];
let promptTokens;
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
function messageText(message) {
    if (typeof message?.content === "string") return message.content;
    if (!Array.isArray(message?.content)) return "";
    return message.content.map((part) => typeof part?.text === "string" ? part.text : "").join(" ");
}
const provider = createServer((request, response) => {
    if (request.method === "GET" && request.url.endsWith("/models")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: [{ id: "crow-0" }] }));
        return;
    }
    providerRequests += 1;
    let raw = "";
    request.on("data", (part) => { raw += part; });
    request.on("end", () => {
        const body = JSON.parse(raw);
        const messages = Array.isArray(body.messages) ? body.messages : [];
        const lastUser = messages.findLastIndex((message) => message.role === "user");
        const userText = lastUser < 0 ? "" : messageText(messages[lastUser]);
        if (userText.startsWith("The crow brings flock")) {
            flockPrompts.push(userText);
        }
        const toolReplies = lastUser < 0 ? 0 : messages.slice(lastUser + 1).filter((message) => message.role === "tool").length;
        response.writeHead(200, { "content-type": "text/event-stream" });
        if (userText.includes("EDIT THE NEST") && toolReplies === 0) {
            response.write(streamChunk(body.model, {
                role: "assistant",
                tool_calls: [{ index: 0, id: `nest-${providerRequests}`, type: "function", function: { name: "write", arguments: JSON.stringify({ path: "nest.txt", content: "twigs\nmud\nfeathers\n" }) } }],
            }, "tool_calls"));
        } else {
            response.write(streamChunk(body.model, { role: "assistant", content: "The crow checked the context." }, "stop"));
        }
        if (promptTokens !== undefined) response.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: promptTokens, completion_tokens: 5, total_tokens: promptTokens + 5 } })}\n\n`);
        response.end("data: [DONE]\n\n");
    });
});

const trial = startTrial();
let failed = false;
const memorySamples = [];

async function windowMemory(app, label) {
    const sample = await app.evaluate(async ({ BrowserWindow, app: electronApp, webContents: allWebContents }) => {
        const window = BrowserWindow.getAllWindows()[0];
        if (window === undefined) throw new Error("No window to measure.");
        const contents = window.webContents;
        const pid = contents.getOSProcessId();
        const gcAvailable = await contents.executeJavaScript("globalThis.gc?.(); typeof globalThis.gc === 'function'");
        await new Promise((resolve) => setTimeout(resolve, 250));
        const metrics = electronApp.getAppMetrics();
        const metric = metrics.find((entry) => entry.pid === pid);
        if (metric === undefined) throw new Error(`No process metric for ${pid}.`);
        return {
            pid,
            workingSetMiB: metric.memory.workingSetSize / 1024,
            privateMiB: metric.memory.privateBytes === undefined ? null : metric.memory.privateBytes / 1024,
            gcAvailable,
            processes: metrics.length,
            webContents: allWebContents.getAllWebContents().length,
        };
    });
    const entry = { label, at: new Date().toISOString(), ...sample };
    memorySamples.push(entry);
    console.log(`Window memory ${label}: ${entry.workingSetMiB.toFixed(2)} MiB working set, ${entry.privateMiB === null ? "unknown private" : `${entry.privateMiB.toFixed(2)} MiB private`}, ${entry.processes} processes, ${entry.webContents} web contents`);
    return entry;
}
function expectStableWindow(entry, baseline, label) {
    if (entry.processes !== baseline.processes || entry.webContents !== baseline.webContents) throw new Error(`${label} changed the process or web contents count: ${JSON.stringify({ baseline, entry })}`);
}
try {
    await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
    configureFauxHome(trial.home, provider.address().port, "auto", [], 1_000_000);
    const app = await trial.launch({ args: ["--js-flags=--expose-gc"] });
    const page = await app.firstWindow();
    await page.waitForSelector('.app[data-sessions="0"]', { timeout: 45_000 });
    await trial.waitForHost();
    await page.locator(".composer-input:visible").first().fill("Check the crow's context.");
    await page.locator(".composer-input:visible").first().press("Enter");
    await page.waitForSelector('[data-session][data-phase="attached"]', { timeout: 45_000 });
    await page.getByText("The crow checked the context.").waitFor({ timeout: 45_000 });
    await until("the context meter", async () => (await page.locator(".context-pill").count()) > 0);
    await page.locator(".context-pill").click();
    await page.getByRole("button", { name: "Open context view" }).click();
    await page.locator(".context-view").waitFor({ timeout: 15_000 });
    await page.getByText("Environment", { exact: true }).waitFor();
    await until("the full context report", async () => (await page.locator(".context-view-note").allTextContents()).some((text) => text.includes("category estimates") && !text.includes("partial")));
    await page.locator(".context-section-toggle", { hasText: "Context window" }).click();
    if (await page.locator(".context-view-summary").count() !== 0) throw new Error("The Context section did not collapse.");
    await page.locator(".context-section-toggle", { hasText: "Context window" }).click();
    await page.locator(".context-view-summary").waitFor();
    await page.getByRole("button", { name: /Skills/ }).first().click();
    await page.getByRole("button", { name: /Instruction files/ }).click();
    await page.getByRole("button", { name: /Large messages and reads/ }).click();
    await until("context details", async () => !(await page.locator(".context-view").innerText()).includes("Loading details."));
    const evidence = process.env.CONTEXT_EVIDENCE_DIR;
    if (evidence) mkdirSync(evidence, { recursive: true });
    const screenshot = async (name) => {
        if (evidence) await page.screenshot({ path: join(evidence, name) });
    };
    const layout = await page.locator(".context-view").evaluate((pane) => {
        const disclosures = [...pane.querySelectorAll(".context-view-disclosure")];
        const category = pane.querySelector(".context-view-category.context-view-row");
        const item = pane.querySelector(".context-view-detail-row");
        const footer = pane.querySelector(".context-view-footer");
        const categoryTokens = category?.children[2]?.getBoundingClientRect();
        const itemTokens = item?.children[1]?.getBoundingClientRect();
        return {
            plain: disclosures.length === 2 && disclosures.every((element) => getComputedStyle(element).borderTopWidth === "0px"),
            aligned: categoryTokens !== undefined && itemTokens !== undefined && Math.abs(categoryTokens.right - itemTokens.right) < 1,
            footer: footer?.querySelector(".button.button-primary")?.textContent === "Compact session" && footer.firstElementChild?.textContent?.startsWith("Automatic compaction is checked at "),
            notes: [...pane.querySelectorAll(".context-view-note")].map((element) => element.textContent),
        };
    });
    if (!layout.plain || !layout.aligned || !layout.footer) throw new Error(`Context layout does not match: ${JSON.stringify(layout)}`);
    if (!layout.notes.some((text) => text === "Total measured; category estimates." || text === "Total estimated; category estimates.")) throw new Error(`Unexpected context caveat: ${JSON.stringify(layout.notes)}`);
    if (layout.notes.some((text) => /reserve/i.test(text))) throw new Error("The caveat mentions a reserve without a reserve row.");
    await page.setViewportSize({ width: 1280, height: 800 });
    await screenshot("context-dark.png");
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById("theme.light").click());
    await page.waitForFunction(() => document.documentElement.getAttribute("data-theme") === "light");
    await page.setViewportSize({ width: 900, height: 700 });
    await screenshot("context-light-transition.png");
    await page.waitForTimeout(1000);
    await screenshot("context-light-narrow.png");
    await page.locator(".context-pill").click();
    await screenshot("context-popover.png");
    if (await page.locator(".composer-wrap .context-chips").count() === 0) throw new Error("Conversation environment chips are missing from the composer.");
    await page.locator(".context-pill").click();
    await page.locator(".context-view").getByRole("button", { name: /Instruction files/ }).click();
    await page.locator(".context-view").getByRole("button", { name: /Large messages and reads/ }).click();
    await page.locator(".composer-input:visible").first().fill(`The crow packed a hold. ${"grain ".repeat(2500)}`);
    await page.locator(".composer-input:visible").first().press("Enter");
    await until("the long message reply", async () => (await page.getByText("The crow checked the context.", { exact: true }).count()) >= 2);
    await page.locator(".composer-input:visible").first().fill("The crow is ready to sail.");
    await page.locator(".composer-input:visible").first().press("Enter");
    await until("the next reply", async () => (await page.getByText("The crow checked the context.", { exact: true }).count()) >= 3);
    const requestsBeforeCompact = providerRequests;
    await page.locator(".context-view").getByRole("button", { name: "Compact session" }).click();
    await until("the compaction request", async () => providerRequests > requestsBeforeCompact, 15_000);
    await page.getByText(/Compacted the conversation/).waitFor({ timeout: 15_000 });
    await until("the model window after compaction", async () => (await page.locator(".context-view-summary").innerText()).includes("1.0M"));
    const matchingColors = await page.locator(".context-view").evaluate((pane) => {
        const bar = pane.querySelector(".context-view-bar");
        if (bar === null) return false;
        const segments = [...bar.children];
        const reserve = bar.querySelector(".context-seg-reserve");
        const free = bar.querySelector(".context-seg-free");
        const tick = bar.querySelector(".context-trigger");
        if (reserve === null || free === null || tick === null || segments.indexOf(free) >= segments.indexOf(reserve) || tick.style.left !== "82%") return false;
        return [...pane.querySelectorAll(".context-view-category .context-swatch")].every((swatch) => {
            const tone = [...swatch.classList].find((name) => name.startsWith("context-seg-"));
            const segment = tone === undefined ? null : bar.querySelector(`.${tone}`);
            return segment !== null && getComputedStyle(swatch).backgroundColor === getComputedStyle(segment).backgroundColor;
        });
    });
    if (!matchingColors) throw new Error("A category square does not match its bar segment.");
    await screenshot("context-window.png");
    promptTokens = 810_000;
    await page.locator(".composer-input:visible").first().fill("Measure the crow's long voyage.");
    await page.locator(".composer-input:visible").first().press("Enter");
    await until("near-compaction usage", async () => {
        const match = (await page.locator(".context-view-summary").innerText()).match(/([\d.]+)% used/);
        return match !== null && Number(match[1]) >= 80 && Number(match[1]) < 82;
    }, 15_000);
    await screenshot("context-near-compaction.png");
    promptTokens = undefined;

    await app.evaluate(({ ipcMain }) => {
        let generation = 1;
        let staleOnce = false;
        const toolGroups = [
            { key: "arc", kind: "core", name: "Arc", start: 0, always: 2, estimatedTokens: 200, off: [] },
            { key: "web", kind: "mcp", name: "Web", start: 2, always: 0, estimatedTokens: 0, off: [{ reason: "not_in_agent_list", count: 1, agents: ["reviewer"] }] },
        ];
        const toolItems = [
            { name: "arc_task_list", estimatedTokens: 120, group: "arc", groupName: "Arc", groupKind: "core", state: "always" },
            { name: "arc_task_get", estimatedTokens: 80, group: "arc", groupName: "Arc", groupKind: "core", state: "always" },
            { name: "web_fetch", estimatedTokens: 0, group: "web", groupName: "Web", groupKind: "mcp", state: "off", reason: "not_in_agent_list", agents: ["reviewer"] },
        ];
        const fixture = { unsupported: false, projectionAvailable: true, snapshot: undefined, summaryReads: 0, pageReads: 0 };
        globalThis.contextReportFixture = fixture;
        const snapshot = () => fixture.snapshot ?? `fixture-${generation}`;
        ipcMain.removeHandler("vera:context-report");
        ipcMain.handle("vera:context-report", (_event, _agent, request) => {
            if (fixture.unsupported) return { ok: false, kind: "unsupported" };
            if (request.part === "summary") {
                fixture.summaryReads += 1;
                return { ok: true, part: "summary", snapshot: snapshot(), projection_available: fixture.projectionAvailable, inventory: { extension_tools: 2, custom_agents: 1, tools: 3, tool_groups: toolGroups, tool_groups_omitted: 0 }, categories: fixture.projectionAvailable ? [
                    { label: "Instructions", tokens: 8000, count: 4 },
                    { label: "Skills", tokens: 400, count: 1 },
                    { label: "System tools", tokens: 900, count: 10 },
                    { label: "Messages", tokens: 6500, count: 650 },
                    { label: "System prompt", tokens: 800, count: 1 },
                    { label: "Extension tools", tokens: 700, count: 2 },
                    { label: "Custom agents", tokens: 600, count: 1 },
                ] : [] };
            }
            if (request.cursor !== undefined && !staleOnce && request.part !== "tool-inventory") {
                staleOnce = true;
                generation += 1;
                return { ok: false, kind: "stale" };
            }
            if (request.part !== "tool-inventory") fixture.pageReads += 1;
            if (request.part === "extension-tool-inventory") return { ok: true, part: request.part, snapshot: snapshot(), items: [{ name: "arc_task_list", description: "List saved tasks", estimatedTokens: 0 }, { name: "skill_script", estimatedTokens: 0 }] };
            if (request.part === "tool-inventory") return { ok: true, part: request.part, snapshot: snapshot(), items: toolItems.slice(request.cursor?.component ?? 0) };
            if (request.part === "custom-agent-inventory") return { ok: true, part: request.part, snapshot: snapshot(), items: [{ name: "explorer", description: "Read-only investigation", estimatedTokens: 0 }] };
            const label = fixture.snapshot ?? `snapshot ${generation}`;
            const name = request.cursor === undefined ? `${label} first` : `${label} next`;
            return { ok: true, part: request.part, snapshot: snapshot(), items: Array.from({ length: 40 }, (_, index) => ({ name: `${name} ${index + 1}`, id: `item-${index}`, estimatedTokens: 10 })), ...(request.cursor === undefined ? { next: { component: 40, part: 0 } } : {}) };
        });
    });
    await page.locator(".context-view").getByRole("button", { name: /Skills/ }).first().click();
    await page.setViewportSize({ width: 1280, height: 900 });
    promptTokens = 21_000;
    await page.locator(".composer-input:visible").first().fill("Compare the crow's context categories.");
    await page.locator(".composer-input:visible").first().press("Enter");
    await until("context categories and the Tools section", async () => (await page.locator(".context-tools").count()) === 1 && (await page.locator(".context-view-row").count()) >= 8);
    const inventory = page.locator(".context-view-inventory");
    await inventory.waitFor();
    if (await inventory.getByRole("button", { name: /Extension tools/ }).count() !== 0) throw new Error("The Extension tools row still shows beside the Tools section.");
    const tools = page.locator(".context-tools");
    await tools.getByText("Always sent", { exact: true }).waitFor();
    if (!(await tools.innerText()).includes("System tools plus Extension tools above")) throw new Error("The Tools section is missing its note.");
    const arcGroup = tools.getByRole("button", { name: /Arc/ });
    await windowMemory(app, "tools section before opening a group");
    await arcGroup.click();
    await tools.getByText("arc_task_list", { exact: true }).waitFor();
    await windowMemory(app, "tools group open");
    await screenshot("context-tools-group-open.png");
    if (await arcGroup.getAttribute("aria-expanded") !== "true") throw new Error("The Arc group did not open.");
    const offRow = tools.getByRole("button", { name: /Off/ });
    if (await offRow.getAttribute("aria-expanded") !== "true") throw new Error("The Off group is not open for the reviewer fixture.");
    const webGroup = tools.getByRole("button", { name: /Web/ });
    await webGroup.click();
    await tools.getByText("web_fetch", { exact: true }).waitFor();
    if (await tools.getByText("arc_task_list", { exact: true }).count() !== 0) throw new Error("Opening Web kept the Arc group open.");
    await tools.getByText("Not allowed for reviewer").first().waitFor();
    await webGroup.click();
    if (await tools.getByText("web_fetch", { exact: true }).count() !== 0) throw new Error("A closed group stayed mounted.");
    await arcGroup.click();
    await windowMemory(app, "tools groups closed");
    const customInventory = inventory.getByRole("button", { name: /Custom agents/ });
    await customInventory.click();
    await inventory.getByText("explorer", { exact: true }).waitFor();
    await customInventory.click();
    if (await inventory.getByText("explorer", { exact: true }).count() !== 0) throw new Error("A collapsed inventory list stayed mounted.");
    promptTokens = undefined;
    await page.locator(".context-pill").click();
    const popover = page.locator(".context-pop");
    await until("popover categories", async () => (await popover.locator(".context-legend-row").count()) >= 10);
    const compareSurfaces = async () => page.evaluate(() => {
        const pane = document.querySelector(".context-view");
        const pop = document.querySelector(".context-pop");
        const read = (root, selector) => [...root.querySelectorAll(selector)].map((row) => ({
            label: row.querySelector(".context-view-label, .context-legend-label")?.textContent?.replace(/^[▸▾] /, ""),
            count: row.querySelector(".context-legend-tokens")?.textContent ?? row.children[2]?.textContent,
            color: getComputedStyle(row.querySelector(".context-swatch")).backgroundColor,
            pattern: getComputedStyle(row.querySelector(".context-swatch")).backgroundImage,
        }));
        const bar = (root) => {
            const element = root.querySelector(".context-bar");
            const free = element.querySelector(".context-seg-free");
            const reserve = element.querySelector(".context-seg-reserve");
            const tick = element.querySelector(".context-trigger");
            return {
                tones: [...element.querySelectorAll(".context-seg")].map((segment) => [...segment.classList].find((name) => name.startsWith("context-seg-"))),
                boundary: Math.abs(free.getBoundingClientRect().right - reserve.getBoundingClientRect().left),
                tick: Math.abs(tick.getBoundingClientRect().left - reserve.getBoundingClientRect().left),
                freeColor: getComputedStyle(free).backgroundColor,
                reservePattern: getComputedStyle(reserve).backgroundImage,
            };
        };
        const background = (element) => {
            for (let current = element; current; current = current.parentElement) {
                const color = getComputedStyle(current).backgroundColor;
                if (color !== "rgba(0, 0, 0, 0)" && color !== "transparent") return color;
            }
            throw new Error("No context surface background");
        };
        return { pane: read(pane, ".context-view-rows .context-view-row"), pop: read(pop, ".context-legend-row"), paneBar: bar(pane), popBar: bar(pop), paneBackground: background(pane), popBackground: background(pop), reserveInk: getComputedStyle(pop.querySelector(".context-legend-row")).color };
    });
    const checkSurfaces = async () => {
        const { pane: paneRows, pop: popRows, paneBar, popBar, paneBackground, popBackground, reserveInk } = await compareSurfaces();
        if (JSON.stringify(paneRows) !== JSON.stringify(popRows)) throw new Error(`Context surfaces differ: ${JSON.stringify({ paneRows, popRows })}`);
        if (new Set(paneRows.slice(0, 7).map((row) => row.color)).size !== 7) throw new Error(`Category colours are not distinct: ${JSON.stringify(paneRows)}`);
        if (JSON.stringify(paneRows.slice(-3).map((row) => row.label)) !== JSON.stringify(["Other", "Free space", "Compaction reserve"])) throw new Error(`Unexpected occupancy row order: ${JSON.stringify(paneRows)}`);
        for (const bar of [paneBar, popBar]) {
            if (JSON.stringify(bar.tones.slice(-3)) !== JSON.stringify(["context-seg-other", "context-seg-free", "context-seg-reserve"]) || bar.boundary > 1 || bar.tick > 1) throw new Error(`Unexpected bar order or tick: ${JSON.stringify(bar)}`);
            if (bar.freeColor !== paneRows.at(-2).color || bar.reservePattern !== paneRows.at(-1).pattern || !bar.reservePattern.startsWith("repeating-linear-gradient")) throw new Error(`Swatches do not match their segments: ${JSON.stringify(bar)}`);
        }
        const luminance = (color) => {
            const rgb = color.match(/[\d.]+/g).slice(0, 3).map((value) => Number(value) / 255).map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
            return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
        };
        const contrast = (a, b) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);
        for (const background of [paneBackground, popBackground]) {
            if (contrast(paneBar.freeColor, background) < 3 || contrast(reserveInk, background) < 3) throw new Error(`Occupancy contrast is too low: ${JSON.stringify({ paneBar, background, reserveInk })}`);
        }
        if (paneRows.at(-3).color === paneRows.at(-2).color || paneRows.at(-2).pattern !== "none" || paneRows.at(-1).pattern === "none") throw new Error("Other, free space and reserve are not distinct.");
        const action = await page.locator('[data-view="core.context"] .view-actions').boundingBox();
        const header = await page.locator('[data-view="core.context"] .view-header').boundingBox();
        if (!action || !header || header.x + header.width - (action.x + action.width) > 20) throw new Error("Context actions are not at the right edge.");
        const labelsWrap = await page.locator(".context-view-label, .context-legend-label").evaluateAll((labels) => labels.every((label) => getComputedStyle(label).whiteSpace === "normal" && getComputedStyle(label).textOverflow !== "ellipsis"));
        if (!labelsWrap) throw new Error("A context row label is truncated instead of wrapping.");
    };
    await checkSurfaces();
    await screenshot("context-uat-light-side-by-side.png");
    await page.setViewportSize({ width: 760, height: 700 });
    await checkSurfaces();
    await screenshot("context-uat-light-narrow.png");
    await page.setViewportSize({ width: 1280, height: 900 });
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById("theme.dark").click());
    await page.waitForFunction(() => document.documentElement.getAttribute("data-theme") === "dark");
    await page.waitForTimeout(500);
    await checkSurfaces();
    await screenshot("context-uat-dark-side-by-side.png");
    await page.setViewportSize({ width: 760, height: 700 });
    await checkSurfaces();
    await screenshot("context-uat-dark-narrow.png");
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.locator(".context-pill").click();
    await page.locator(".composer-input:visible").first().fill("Count the crow's messages.");
    await page.locator(".composer-input:visible").first().press("Enter");
    const pane = page.locator(".context-view");
    const messages = pane.getByRole("button", { name: /Messages/ }).first();
    await until("the long-list summary", async () => (await messages.innerText()).includes("6.5K"));
    await messages.click();
    await pane.getByText("snapshot 1 first 1", { exact: true }).waitFor();
    const alignedWithPercentages = await pane.evaluate((element) => {
        const category = element.querySelector(".context-view-category.context-view-row");
        const item = element.querySelector(".context-view-detail-row");
        const categoryTokens = category?.children[2]?.getBoundingClientRect();
        const itemTokens = item?.children[1]?.getBoundingClientRect();
        return { percentage: category?.querySelector(".context-view-percent")?.textContent, categoryRight: categoryTokens?.right, itemRight: itemTokens?.right };
    });
    if (alignedWithPercentages.percentage === undefined || alignedWithPercentages.categoryRight === undefined || alignedWithPercentages.itemRight === undefined || Math.abs(alignedWithPercentages.categoryRight - alignedWithPercentages.itemRight) >= 1) throw new Error(`Child tokens do not align when percentages are shown: ${JSON.stringify(alignedWithPercentages)}`);
    await pane.getByRole("button", { name: "Next page" }).click();
    // The first page request after a new snapshot is refused as stale, so the tab reloads its first page.
    await pane.getByText("snapshot 2 first 1", { exact: true }).waitFor();
    if (await pane.getByText("snapshot 1 first 1", { exact: true }).count() !== 0) throw new Error("Stale page remained after reload.");
    await pane.getByRole("button", { name: "Next page" }).click();
    await pane.getByText("snapshot 2 next 1", { exact: true }).waitFor();
    if (await pane.locator(".context-view-detail-row").count() !== 40) throw new Error("The detail page is not bounded.");
    await screenshot("context-long-pane.png");
    await messages.click();
    if (await pane.getByText("snapshot 2 next 1", { exact: true }).count() !== 0) throw new Error("Collapsed details remained mounted.");
    await messages.click();
    await pane.getByText("snapshot 2 first 1", { exact: true }).waitFor();
    // Repeated context updates replace the open page in place and keep one bounded list.
    const readsBefore = await app.evaluate(() => ({ summaries: globalThis.contextReportFixture.summaryReads, pages: globalThis.contextReportFixture.pageReads }));
    for (let cycle = 0; cycle < 3; cycle += 1) {
        const label = `bounded-${cycle + 1}`;
        const pagesBefore = await app.evaluate(() => globalThis.contextReportFixture.pageReads);
        await app.evaluate((_, snapshot) => { globalThis.contextReportFixture.snapshot = snapshot; }, label);
        await page.locator(".composer-input:visible").first().fill(`Refresh the crow's context ${cycle + 1}.`);
        await page.locator(".composer-input:visible").first().press("Enter");
        await pane.getByText(`${label} first 1`, { exact: true }).waitFor({ timeout: 30_000 });
        if (await app.evaluate(() => globalThis.contextReportFixture.pageReads) <= pagesBefore) throw new Error(`Update ${cycle + 1} did not replace the open page.`);
        if (await pane.locator(".context-view-detail-row").count() !== 40) throw new Error(`Update ${cycle + 1} retained a different page size.`);
        if (await pane.locator(".context-view-detail").count() !== 1) throw new Error(`Update ${cycle + 1} mounted another detail list.`);
        if ((await pane.textContent()).includes("Loading details.")) throw new Error(`Update ${cycle + 1} blanked the expanded rows.`);
    }
    const readsAfter = await app.evaluate(() => ({ summaries: globalThis.contextReportFixture.summaryReads, pages: globalThis.contextReportFixture.pageReads }));
    if (readsAfter.pages - readsBefore.pages !== 3) throw new Error(`Repeated updates read ${readsAfter.pages - readsBefore.pages} pages.`);
    if (readsAfter.summaries - readsBefore.summaries > 6) throw new Error(`Repeated updates read ${readsAfter.summaries - readsBefore.summaries} summaries.`);
    await app.evaluate(() => { globalThis.contextReportFixture.projectionAvailable = false; });
    await page.locator(".composer-input:visible").first().fill("Check a snapshot without a category split.");
    await page.locator(".composer-input:visible").first().press("Enter");
    await pane.getByText(/^Total (estimated|measured)\. No category split in this snapshot\.$/).waitFor();
    const missingProjectionNotes = await pane.locator(".context-view-section:not(.context-tools) .context-view-note").allTextContents();
    if (missingProjectionNotes.length !== 1 || missingProjectionNotes[0].includes("category estimates")) throw new Error(`Unexpected missing projection notes: ${JSON.stringify(missingProjectionNotes)}`);
    await app.evaluate(() => { globalThis.contextReportFixture.unsupported = true; });
    await page.locator(".composer-input:visible").first().fill("Check an older host.");
    await page.locator(".composer-input:visible").first().press("Enter");
    await pane.getByText(/category estimates \(partial\)/).waitFor();
    await screenshot("context-older-host.png");
    await page.locator(".context-pill").click();
    await popover.getByText("Breakdown is partial, earlier items may be missing.").waitFor();
    await page.locator(".context-pill").click();
    await page.getByRole("button", { name: "New Chat", exact: true }).click();
    const workspace = join(trial.home, "crow-workspace");
    execFileSync("git", ["init", "-b", "main", workspace], { stdio: "ignore" });
    writeFileSync(join(workspace, "roost.txt"), "twigs\n");
    const git = (...args) => execFileSync("git", ["-C", workspace, "-c", "user.name=Crow", "-c", "user.email=crow@example.com", "-c", "commit.gpgsign=false", ...args], { stdio: "ignore" });
    git("add", "roost.txt");
    git("commit", "-m", "roost");
    git("checkout", "-b", "crows");
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, workspace);
    await page.locator(".folder-picker button:visible").first().click();
    await page.getByRole("menuitem", { name: "Open folder…" }).click();
    await page.locator(".folder-picker").getByText("crow-workspace").waitFor();
    await page.locator(".composer-input:visible").first().fill("Inspect the crow's workspace.");
    await page.locator(".composer-input:visible").first().press("Enter");
    await pane.getByText("crow-workspace", { exact: true }).waitFor();
    await pane.getByText("crows", { exact: true }).waitFor();
    const interactiveEnvironment = await pane.locator(".context-environment-row").evaluateAll((rows) => rows.some((row) => row.matches("button, a") || row.querySelector("button, a") !== null));
    if (interactiveEnvironment) throw new Error("Environment facts look interactive.");
    await screenshot("context-workspace.png");
    await page.getByText("The crow checked the context.").last().waitFor();
    const flock = [];
    for (let index = 0; index < 80; index += 1) {
        const path = join(trial.home, `flock-${String(index + 1).padStart(2, "0")}.png`);
        writeFileSync(path, await sharp({ create: { width: 1, height: 1, channels: 4, background: { r: index + 1, g: (index * 7 + 3) % 256, b: (index * 13 + 5) % 256, alpha: 1 } } }).png().toBuffer());
        flock.push(path);
    }
    for (let batch = 0; batch < 10; batch += 1) {
        await until(`turn ${batch} to finish`, async () => (await page.locator('.composer-inner:visible button[aria-label="Send"]').count()) > 0, 30_000);
        const picked = flock.slice(batch * 8, batch * 8 + 8);
        const names = picked.map((path) => basename(path));
        await app.evaluate(({ dialog }, paths) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: paths }); }, picked);
        await chooseAddRow(page, /^Add files or photos/);
        await until(`the image batch ${batch + 1}`, async () => {
            const titles = await page.locator('.composer-inner:visible .chip-file[data-attaching="false"]').evaluateAll((chips) => chips.map((chip) => chip.getAttribute("title")));
            return names.every((name) => titles.includes(name));
        }, 30_000);
        await page.locator(".composer-input:visible").first().fill(`The crow brings flock ${batch + 1}.`);
        await page.locator(".composer-input:visible").first().press("Enter");
        await until(`the image batch ${batch + 1} request`, async () => flockPrompts.some((text) => text.includes(`flock ${batch + 1}.`)), 30_000);
        await until(`the image batch ${batch + 1} turn`, async () => (await page.locator('.composer-inner:visible button[aria-label="Send"]').count()) > 0, 45_000);
    }
    const image = join(trial.home, "crow.png");
    writeFileSync(image, Buffer.from(PNG, "base64"));
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, image);
    await chooseAddRow(page, /^Add files or photos/);
    await page.locator('.composer-inner:visible .chip-file[title="crow.png"][data-attaching="false"]').waitFor({ timeout: 15_000 });
    await page.locator(".composer-input:visible").first().fill("The crow brings a photo.");
    await page.locator(".composer-input:visible").first().press("Enter");
    await until("the photo prompt", async () => (await page.locator(".composer-input:visible").first().inputValue()) === "", 10_000);
    await until("the photo turn", async () => (await page.locator('.composer-inner:visible button[aria-label="Send"]').count()) > 0, 45_000);
    await page.locator(".composer-input:visible").first().fill("EDIT THE NEST");
    await page.locator(".composer-input:visible").first().press("Enter");
    await page.getByText("nest.txt", { exact: true }).first().waitFor({ timeout: 15_000 });
    await until("the edit turn", async () => (await page.locator('.composer-inner:visible button[aria-label="Send"]').count()) > 0, 45_000);
    git("add", "nest.txt");
    git("commit", "-m", "nest");
    const overview = page.locator(".overview-pop");
    await page.waitForTimeout(3000);
    // Count the wire request the popover makes; the fallback never sends one.
    await app.evaluate(({ ipcMain }) => {
        globalThis.__sessionOverviewRequests = 0;
        ipcMain.on("vera:session-send", (_event, _pane, text) => {
            if (typeof text === "string" && text.includes('"type":"session_overview"')) globalThis.__sessionOverviewRequests += 1;
        });
    });
    const memoryBaseline = await windowMemory(app, "closed before opening");
    await page.locator('button[aria-label="Session overview"]:visible').last().click();
    await overview.waitFor();
    const changesRow = overview.locator(".overview-row", { hasText: "crow-workspace · crows" });
    await changesRow.waitFor();
    await overview.locator(".overview-source-name").getByText("crow.png", { exact: true }).waitFor();
    const sourceTexts = await overview.locator(".overview-source-name").allTextContents();
    const viewAll = await overview.getByRole("button", { name: "View all", exact: true }).count();
    // A host page holds 8 of the 81 sources while the client transcript holds all 81, so this
    // note proves the popover rendered the on-demand reply rather than the fallback.
    await overview.locator(".overview-note").getByText("Newest 8 of 81 images", { exact: true }).waitFor();
    if (sourceTexts.length !== 3) throw new Error(`The collapsed overview showed ${sourceTexts.length} sources, expected 3.`);
    const overviewRequests = await app.evaluate(() => globalThis.__sessionOverviewRequests ?? 0);
    if (overviewRequests < 1) throw new Error("The overview did not request on-demand data from the host.");
    console.log(`Overview sources: ${JSON.stringify({ count: sourceTexts.length, sourceTexts, viewAll, overviewRequests })}`);
    await page.waitForTimeout(500);
    const memoryAfterOpen = await windowMemory(app, "open after load");
    expectStableWindow(memoryAfterOpen, memoryBaseline, "Opening the overview");
    const sourcePages = Math.ceil((flock.length + 1) / 8);
    for (let cycle = 0; cycle < 3; cycle += 1) {
        await overview.getByRole("button", { name: "View all", exact: true }).click();
        for (let index = 1; index < sourcePages; index += 1) {
            await overview.getByRole("button", { name: "Next sources" }).click();
            await overview.locator(".overview-meta").getByText(`${index + 1} / ${sourcePages}`, { exact: true }).waitFor();
            const expectedRows = index === sourcePages - 1 ? flock.length + 1 - index * 8 : 8;
            await until(`sources page ${index + 1}`, async () => (await overview.locator(".overview-source").count()) === expectedRows, 15_000);
        }
        const expectedLastPage = flock.length + 1 - (sourcePages - 1) * 8;
        const lastPageRows = await overview.locator(".overview-source").count();
        if (lastPageRows !== expectedLastPage) throw new Error(`The last sources page showed ${lastPageRows} rows, expected ${expectedLastPage}.`);
        if (await overview.getByRole("button", { name: "Next sources" }).isEnabled()) throw new Error("The last sources page still offered Next.");
        const paged = await windowMemory(app, `after paging cycle ${cycle + 1}`);
        expectStableWindow(paged, memoryBaseline, "Paging the sources");
        await overview.getByRole("button", { name: "Show less", exact: true }).click();
    }
    const memoryAfterPaging = memorySamples.at(-1);
    await page.locator('button[aria-label="Session overview"]:visible').last().click();
    await overview.waitFor({ state: "detached" });
    await page.waitForTimeout(10_000);
    const memoryAfterClose = await windowMemory(app, "closed after paging");
    expectStableWindow(memoryAfterClose, memoryBaseline, "Closing the overview");
    const retainedMiB = memoryAfterClose.workingSetMiB - memoryBaseline.workingSetMiB;
    const pagingGrowthMiB = memoryAfterPaging.workingSetMiB - memoryAfterOpen.workingSetMiB;
    console.log(`Overview memory: open ${(memoryAfterOpen.workingSetMiB - memoryBaseline.workingSetMiB).toFixed(2)} MiB, paging ${pagingGrowthMiB.toFixed(2)} MiB, retained after close ${retainedMiB.toFixed(2)} MiB`);
    if (pagingGrowthMiB > 8) throw new Error(`Paging grew the window by ${pagingGrowthMiB.toFixed(2)} MiB.`);
    if (retainedMiB > 12) throw new Error(`Closing the overview retained ${retainedMiB.toFixed(2)} MiB.`);
    if (evidence) writeFileSync(join(evidence, "context-overview-memory.json"), `${JSON.stringify(memorySamples, null, 2)}\n`);
    await page.locator('button[aria-label="Session overview"]:visible').last().click();
    await overview.waitFor();
    const overviewHeadings = await overview.locator(".overview-heading").allTextContents();
    if (!overviewHeadings.includes("Changes") || !overviewHeadings.includes("Sources") || overviewHeadings.includes("Subagents")) throw new Error(`Unexpected overview sections: ${JSON.stringify(overviewHeadings)}`);
    const changesText = await changesRow.innerText();
    if (!changesText.includes("+3") || !changesText.includes("-0")) throw new Error(`Unexpected change totals: ${changesText}`);
    await overview.locator(".overview-source-name").getByText("crow.png", { exact: true }).waitFor();
    await screenshot("context-session-overview.png");
    await changesRow.click();
    const rightChanges = page.locator(".changes-view:visible");
    await rightChanges.waitFor({ timeout: 15_000 });
    await page.locator('[data-location="rightPane"] .switcher-item[data-active="true"]').getByText("Changes · crow-workspace", { exact: true }).waitFor();
    const changesTabs = (await page.locator('[data-location="rightPane"] .switcher-item').allTextContents()).map((label) => label.trim()).filter((label) => label.startsWith("Changes"));
    if (changesTabs.length !== 1 || changesTabs[0] === "Changes") throw new Error(`Expected only the repository Changes tab, found ${JSON.stringify(changesTabs)}`);
    await rightChanges.getByText("nest.txt", { exact: true }).first().waitFor({ timeout: 15_000 });
    await page.locator(".composer-inner:visible").getByText("crow-workspace", { exact: true }).waitFor();
    await page.locator('button[aria-label="Session overview"]:visible').last().click();
    await overview.waitFor();
    const secondImage = join(trial.home, "crow-two.png");
    writeFileSync(secondImage, Buffer.from(PNG, "base64"));
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, secondImage);
    const chipsBefore = await page.locator(".composer-inner:visible .chip-file").count();
    await overview.getByRole("button", { name: "Add a source" }).click();
    await until("the picked source", async () => (await page.locator(".composer-inner:visible .chip-file").count()) > chipsBefore);
    await page.locator('.composer-inner:visible .chip-file[title="crow-two.png"][data-attaching="false"]').waitFor({ timeout: 15_000 });
    await page.locator('button[aria-label="Session overview"]:visible').last().click();
    await screenshot("context-source-staged.png");
    await page.locator('[data-location="rightPane"] .switcher-item').getByText("Context window", { exact: true }).click();
    await page.locator(".context-view").waitFor();
    await page.getByRole("button", { name: "New Chat", exact: true }).click();
    const plainFolder = join(trial.home, "crow-plain-folder");
    mkdirSync(plainFolder, { recursive: true });
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, plainFolder);
    await page.locator(".folder-picker button:visible").first().click();
    await page.getByRole("menuitem", { name: "Open folder…" }).click();
    await page.locator(".folder-picker").getByText("crow-plain-folder").waitFor();
    await page.locator(".composer-input:visible").first().fill("Inspect the crow's plain folder.");
    await page.locator(".composer-input:visible").first().press("Enter");
    await pane.getByText("crow-plain-folder", { exact: true }).waitFor();
    await page.getByText("The crow checked the context.").last().waitFor();
    await page.waitForTimeout(500);
    if (await pane.locator(".context-environment-row").count() !== 2) throw new Error("A non-Git folder showed a branch.");
    if (await pane.locator(".context-environment-row button, .context-environment-row a").count() !== 0) throw new Error("Plain folder facts look interactive.");
    await screenshot("context-uat-plain-folder.png");
} catch (error) {
    failed = true;
    console.error(error);
} finally {
    try { await trial.cleanup(); } catch (error) { failed = true; console.error(error); }
    await new Promise((resolve) => provider.close(resolve));
}
if (failed) process.exitCode = 1;
