import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

import { configureFauxHome, streamChunk, until } from "./faux-home.mjs";
import { startTrial } from "./trial.mjs";

let providerRequests = 0;
let promptTokens;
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
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(streamChunk(body.model, { role: "assistant", content: "The crow checked the context." }, "stop"));
        if (promptTokens !== undefined) response.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: promptTokens, completion_tokens: 5, total_tokens: promptTokens + 5 } })}\n\n`);
        response.end("data: [DONE]\n\n");
    });
});

const trial = startTrial();
let failed = false;
try {
    await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
    configureFauxHome(trial.home, provider.address().port, "auto");
    const app = await trial.launch();
    const page = await app.firstWindow();
    await page.waitForSelector('.app[data-sessions="0"]', { timeout: 45_000 });
    await trial.waitForHost();
    await page.locator(".composer-input").fill("Check the crow's context.");
    await page.locator(".composer-input").press("Enter");
    await page.waitForSelector('[data-session][data-phase="attached"]', { timeout: 45_000 });
    await page.getByText("The crow checked the context.").waitFor({ timeout: 45_000 });
    await until("the context meter", async () => (await page.locator(".context-pill").count()) > 0);
    await page.locator(".context-pill").click();
    await page.getByRole("button", { name: "Open context view" }).click();
    await page.locator(".context-view").waitFor({ timeout: 15_000 });
    await page.getByText("Environment", { exact: true }).waitFor();
    await until("the full context report", async () => (await page.locator(".context-view-note").allTextContents()).some((text) => text.includes("category estimates") && !text.includes("partial")));
    await page.locator(".context-section-toggle").click();
    if (await page.locator(".context-view-summary").count() !== 0) throw new Error("The Context section did not collapse.");
    await page.locator(".context-section-toggle").click();
    await page.locator(".context-view-summary").waitFor();
    await page.getByRole("button", { name: /Instructions/ }).first().click();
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
            footer: footer?.querySelector(".button.button-primary")?.textContent === "Compact session" && footer.firstElementChild?.textContent?.startsWith("Auto-compact at "),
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
    const themeColors = () => page.evaluate(() => {
        const tab = document.querySelector('[data-location="rightPane"] .switcher-item[data-active="true"]');
        const toggle = document.querySelector('[data-location="rightPane"] [data-header-toggle="rightPane"]');
        if (tab === null || toggle === null) throw new Error("Pane controls not found");
        return {
            tabBackground: getComputedStyle(tab).backgroundColor,
            tabColor: getComputedStyle(tab).color,
            toggleBackground: getComputedStyle(toggle).backgroundColor,
            toggleColor: getComputedStyle(toggle).color,
            selected: getComputedStyle(document.documentElement).getPropertyValue("--vera-surface-selected").trim(),
            tabAnimations: tab.getAnimations().map((animation) => animation.playState),
            toggleAnimations: toggle.getAnimations().map((animation) => animation.playState),
        };
    });
    const initialThemeColors = await themeColors();
    await screenshot("context-light-transition.png");
    await page.waitForTimeout(1000);
    const settledThemeColors = await themeColors();
    console.log(`Light pane colours: initial ${JSON.stringify(initialThemeColors)}, settled ${JSON.stringify(settledThemeColors)}`);
    await screenshot("context-light-narrow.png");
    await page.locator(".context-pill").click();
    await screenshot("context-popover.png");
    if (await page.locator(".session-composer .context-chips").count() === 0) throw new Error("Conversation environment chips are missing above the composer.");
    await page.locator(".context-pill").click();
    await page.locator(".context-view").getByRole("button", { name: /Instruction files/ }).click();
    await page.locator(".context-view").getByRole("button", { name: /Large messages and reads/ }).click();
    await page.locator(".composer-input").fill(`The crow packed a hold. ${"grain ".repeat(2500)}`);
    await page.locator(".composer-input").press("Enter");
    await until("the long message reply", async () => (await page.getByText("The crow checked the context.", { exact: true }).count()) >= 2);
    await page.locator(".composer-input").fill("The crow is ready to sail.");
    await page.locator(".composer-input").press("Enter");
    await until("the next reply", async () => (await page.getByText("The crow checked the context.", { exact: true }).count()) >= 3);
    const requestsBeforeCompact = providerRequests;
    await page.locator(".context-view").getByRole("button", { name: "Compact session" }).click();
    await until("the compaction request", async () => providerRequests > requestsBeforeCompact, 15_000);
    await page.getByText(/Compacted the conversation/).waitFor({ timeout: 15_000 });
    await until("the model window after compaction", async () => (await page.locator(".context-view-summary").innerText()).includes("32K"));
    const matchingColors = await page.locator(".context-view").evaluate((pane) => {
        const bar = pane.querySelector(".context-view-bar");
        if (bar === null) return false;
        const segments = [...bar.children];
        const reserve = bar.querySelector(".context-seg-reserve");
        const free = bar.querySelector(".context-seg-free");
        const tick = bar.querySelector(".context-trigger");
        if (reserve === null || free === null || tick === null || segments.indexOf(reserve) >= segments.indexOf(free) || tick.style.left !== "82%") return false;
        return [...pane.querySelectorAll(".context-view-category .context-swatch")].every((swatch) => {
            const tone = [...swatch.classList].find((name) => name.startsWith("context-seg-"));
            const segment = tone === undefined ? null : bar.querySelector(`.${tone}`);
            return segment !== null && getComputedStyle(swatch).backgroundColor === getComputedStyle(segment).backgroundColor;
        });
    });
    if (!matchingColors) throw new Error("A category square does not match its bar segment.");
    await screenshot("context-window.png");
    promptTokens = 25_800;
    await page.locator(".composer-input").fill("Measure the crow's long voyage.");
    await page.locator(".composer-input").press("Enter");
    await until("near-compaction usage", async () => {
        const match = (await page.locator(".context-view-summary").innerText()).match(/([\d.]+)% used/);
        return match !== null && Number(match[1]) >= 80 && Number(match[1]) < 82;
    }, 15_000);
    await screenshot("context-near-compaction.png");
    promptTokens = undefined;

    await app.evaluate(({ ipcMain }) => {
        let generation = 1;
        let staleOnce = false;
        const fixture = { unsupported: false, projectionAvailable: true };
        globalThis.contextReportFixture = fixture;
        ipcMain.removeHandler("vera:context-report");
        ipcMain.handle("vera:context-report", (_event, _agent, request) => {
            if (fixture.unsupported) return { ok: false, kind: "unsupported" };
            if (request.part === "summary") return { ok: true, part: "summary", snapshot: `fixture-${generation}`, projection_available: fixture.projectionAvailable, categories: fixture.projectionAvailable ? [{ label: "Messages", tokens: 6500, count: 650 }] : [] };
            if (request.cursor !== undefined && !staleOnce) {
                staleOnce = true;
                generation += 1;
                return { ok: false, kind: "stale" };
            }
            const name = request.cursor === undefined ? `snapshot ${generation} first` : `snapshot ${generation} next`;
            return { ok: true, part: request.part, snapshot: `fixture-${generation}`, items: Array.from({ length: 40 }, (_, index) => ({ name: `${name} ${index + 1}`, id: `item-${index}`, estimatedTokens: 10 })), ...(request.cursor === undefined ? { next: { component: 40, part: 0 } } : {}) };
        });
    });
    await page.locator(".context-pill").click();
    const popover = page.locator(".context-pop");
    await popover.getByRole("button", { name: "List every message" }).click();
    await popover.getByText("snapshot 1 first 1", { exact: true }).waitFor();
    await popover.getByRole("button", { name: "Next page" }).click();
    await popover.getByText("snapshot 2 first 1", { exact: true }).waitFor();
    if (await popover.getByText("snapshot 1 first 1", { exact: true }).count() !== 0) throw new Error("Stale page remained after reload.");
    await popover.getByRole("button", { name: "Next page" }).click();
    await popover.getByText("snapshot 2 next 1", { exact: true }).waitFor();
    if (await popover.locator(".context-message").count() !== 40) throw new Error("The detail page is not bounded.");
    await screenshot("context-long-list.png");
    await popover.getByRole("button", { name: "First page" }).click();
    await popover.getByText("snapshot 2 first 1", { exact: true }).waitFor();
    await page.locator(".context-pill").click();
    await page.locator(".composer-input").fill("Count the crow's messages.");
    await page.locator(".composer-input").press("Enter");
    const pane = page.locator(".context-view");
    const messages = pane.getByRole("button", { name: /Messages/ }).first();
    await until("the long-list summary", async () => (await messages.innerText()).includes("6.5K"));
    await messages.click();
    await pane.getByText("snapshot 2 first 1", { exact: true }).waitFor();
    const alignedWithPercentages = await pane.evaluate((element) => {
        const category = element.querySelector(".context-view-category.context-view-row");
        const item = element.querySelector(".context-view-detail-row");
        const categoryTokens = category?.children[2]?.getBoundingClientRect();
        const itemTokens = item?.children[1]?.getBoundingClientRect();
        return { percentage: category?.querySelector(".context-view-percent")?.textContent, categoryRight: categoryTokens?.right, itemRight: itemTokens?.right };
    });
    if (alignedWithPercentages.percentage === undefined || alignedWithPercentages.categoryRight === undefined || alignedWithPercentages.itemRight === undefined || Math.abs(alignedWithPercentages.categoryRight - alignedWithPercentages.itemRight) >= 1) throw new Error(`Child tokens do not align when percentages are shown: ${JSON.stringify(alignedWithPercentages)}`);
    await pane.getByRole("button", { name: "Next page" }).click();
    await pane.getByText("snapshot 2 next 1", { exact: true }).waitFor();
    await screenshot("context-long-pane.png");
    await messages.click();
    if (await pane.getByText("snapshot 2 next 1", { exact: true }).count() !== 0) throw new Error("Collapsed details remained mounted.");
    await messages.click();
    await pane.getByText("snapshot 2 first 1", { exact: true }).waitFor();
    await app.evaluate(() => { globalThis.contextReportFixture.projectionAvailable = false; });
    await page.locator(".composer-input").fill("Check a snapshot without a category split.");
    await page.locator(".composer-input").press("Enter");
    await pane.getByText(/^Total (estimated|measured)\. No category split in this snapshot\.$/).waitFor();
    const missingProjectionNotes = await pane.locator(".context-view-note").allTextContents();
    if (missingProjectionNotes.length !== 1 || missingProjectionNotes[0].includes("category estimates")) throw new Error(`Unexpected missing projection notes: ${JSON.stringify(missingProjectionNotes)}`);
    await app.evaluate(() => { globalThis.contextReportFixture.unsupported = true; });
    await page.locator(".composer-input").fill("Check an older host.");
    await page.locator(".composer-input").press("Enter");
    await pane.getByText(/category estimates \(partial\)/).waitFor();
    await screenshot("context-older-host.png");
    await page.locator(".context-pill").click();
    await popover.getByText("Breakdown is partial, earlier items may be missing.").waitFor();
    await page.locator(".context-pill").click();
    await page.getByRole("button", { name: "New Chat" }).click();
    await page.getByText("Open a session to see its context.").waitFor();
    await screenshot("context-empty.png");
    const workspace = join(trial.home, "crow-workspace");
    mkdirSync(join(workspace, ".git"), { recursive: true });
    writeFileSync(join(workspace, ".git", "HEAD"), "ref: refs/heads/crows\n");
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, workspace);
    await page.locator(".folder-picker button").click();
    await page.getByRole("menuitem", { name: "Open folder…" }).click();
    await page.locator(".folder-picker").getByText("crow-workspace").waitFor();
    await page.locator(".composer-input").fill("Inspect the crow's workspace.");
    await page.locator(".composer-input").press("Enter");
    await pane.getByText("crow-workspace", { exact: true }).waitFor();
    await pane.getByText("crows", { exact: true }).waitFor();
    const interactiveEnvironment = await pane.locator(".context-environment-row").evaluateAll((rows) => rows.some((row) => row.matches("button, a") || row.querySelector("button, a") !== null));
    if (interactiveEnvironment) throw new Error("Environment facts look interactive.");
    await screenshot("context-workspace.png");
    console.log("Context view and popover passed.");
} catch (error) {
    failed = true;
    console.error(error);
} finally {
    try { await trial.cleanup(); } catch (error) { failed = true; console.error(error); }
    await new Promise((resolve) => provider.close(resolve));
}
if (failed) process.exitCode = 1;
