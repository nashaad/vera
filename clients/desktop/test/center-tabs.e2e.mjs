// Center tab limit: a full center reuses its least recently used tab, and a limit of 1 hides the center strip and "+".
// Run with: node clients/desktop/test/center-tabs.e2e.mjs

import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

import { configureFauxHome, until } from "./faux-home.mjs";
import { startTrial } from "./trial.mjs";

const provider = createServer((request, response) => {
    request.resume();
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ data: [{ id: "crow-0" }] }));
});

const trial = startTrial();
trial.writeFlags({ work: "on", output: "on", review: "on", plan: "on", files: "on" });
let failed = false;
let page;
let app;

const strip = '[data-switcher="center"]';
const centerTabs = () => page.locator(`${strip} [data-tab]`);
const centerContainers = async () => centerTabs().evaluateAll((nodes) => nodes.map((node) => node.dataset.container));
const launcher = () => page.locator('[data-location="center"] [data-pane-launcher]');

async function setCenterTabs(centerTabsConfig) {
    const path = join(trial.home, "config.json");
    const config = JSON.parse(readFileSync(path, "utf8"));
    writeFileSync(path, JSON.stringify({ ...config, desktop: { centerTabs: centerTabsConfig } }, null, 2));
}

async function boot() {
    app = await trial.launch();
    page = await app.firstWindow();
    await page.waitForSelector(".app[data-sessions]", { timeout: 45_000 });
    await trial.waitForHost();
}

async function openKind(container) {
    await launcher().click();
    await page.locator('[role="listbox"] input').waitFor({ timeout: 5_000 });
    await page.locator(`[data-pane-option="${container}"]`).click();
    await page.locator('[role="listbox"] input').waitFor({ state: "detached", timeout: 5_000 });
}

try {
    await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
    configureFauxHome(trial.home, provider.address().port);

    await setCenterTabs({ max: 2 });
    await boot();
    await openKind("core.plan");
    await openKind("core.files");
    const full = await centerContainers();
    await openKind("core.review");
    await until("the new tab shown", async () => (await centerContainers()).includes("core.review"));
    const after = await centerContainers();
    if (after.length > 2) throw new Error(`The center holds ${after.join()} with a limit of 2.`);
    if (full.length === 2 && after.join() === full.join()) throw new Error("The full center did not take the new tab.");
    await app.close();

    await setCenterTabs({ max: 1 });
    await boot();
    await page.locator('[data-location="center"]').waitFor({ timeout: 15_000 });
    if (await page.locator(strip).count() !== 0) throw new Error("The center strip shows with a limit of 1.");
    if (await launcher().count() !== 0) throw new Error("The center + shows with a limit of 1.");

    console.log("center tabs e2e passed");
} catch (error) {
    failed = true;
    console.error(error);
    if (page !== undefined) console.error("Center tabs:", await centerContainers().catch(() => "unreadable"));
} finally {
    await trial.cleanup();
    provider.closeAllConnections();
    await new Promise((resolve) => provider.close(resolve));
}
process.exit(failed ? 1 : 0);
