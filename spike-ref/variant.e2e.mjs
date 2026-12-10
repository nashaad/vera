// Attribution: which panel state retains renderer memory on close, and whether a CSS-level
// fix (content-visibility, fewer rendered rows, no scroll container) changes it.
// One variant per launch, because retention carries over between cycles.
//
//   unset VERA_HOME; export VERA_HOME=$(mktemp -d /tmp/vera-test-home.XXXXXX)
//   node spike/variant.e2e.mjs baseline
//   node spike/variant.e2e.mjs cv-auto|few-rows|no-scroll|context-close

import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

import { streamChunk, until } from "../clients/desktop/test/faux-home.mjs";
import { startTrial } from "../clients/desktop/test/trial.mjs";
import { addSyntheticThreads, readProjectRecord, sample, seedProjectFiles, settle, writeTrialConfig } from "./lib/measure.mjs";

const variant = process.argv[2] ?? "baseline";
const THREADS = 40;
const FILES = 120;
const outputDir = join(process.cwd(), "spike", "out");
mkdirSync(outputDir, { recursive: true });
const trial = startTrial();
writeTrialConfig(trial.home, 1);
const provider = createServer((request, response) => {
    if (request.method === "GET" && request.url.endsWith("/models")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: [{ id: "crow-0" }] }));
        return;
    }
    request.resume();
    request.on("end", () => {
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(streamChunk("crow-0", { role: "assistant", content: "The crow is ready." }, "stop"));
        response.end("data: [DONE]\n\n");
    });
});

const CSS = {
    baseline: "",
    "cv-auto": ".thread-row { content-visibility: auto; contain-intrinsic-size: 48px; }",
    "few-rows": ".thread-row:nth-child(n+9) { display: none; } .thread-group-count { display: none; }",
    "no-scroll": ".threads-scroll { overflow: visible !important; }",
};

try {
    await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
    writeTrialConfig(trial.home, provider.address().port);
    const app = await trial.launch({ args: ["--js-flags=--expose-gc"] });
    const page = await app.firstWindow();
    await page.waitForSelector('.app[data-sessions="0"]', { timeout: 60_000 });
    await trial.waitForHost();
    await page.locator(".composer-input:visible").first().fill("Say hello, crow.");
    await page.locator(".composer-input:visible").first().press("Enter");
    await until("a plain session row", async () => (await page.locator("[data-session]").count()) > 0, 60_000);
    const plainSession = await page.locator("[data-session]").first().getAttribute("data-session");
    const created = await page.evaluate(async () => await window.veraDesktop.projects("create", {
        title: "Crow Project", ask: "Keep the nest in order while the flock is away.",
    }));
    if (!created.ok) throw new Error(`create failed: ${JSON.stringify(created)}`);
    const projectId = created.value.id;
    const started = await page.evaluate(async (id) => await window.veraDesktop.startProjectCoordinator(id), projectId);
    if (!started.ok) throw new Error(`start failed: ${JSON.stringify(started)}`);
    await until("coordinator in the record", async () => {
        try { return readProjectRecord(trial.home, projectId).sessions.length > 0; } catch { return false; }
    }, 30_000);
    addSyntheticThreads(trial.home, projectId, THREADS);
    seedProjectFiles(trial.home, projectId, FILES);
    const projectsHeader = page.locator('button[data-kind="projects"]');
    await projectsHeader.click();
    await settle(300);
    await projectsHeader.click();
    await page.locator(`[data-project="${projectId}"]`).waitFor({ timeout: 45_000 });
    await settle(500);

    const samples = [];
    samples.push(await sample(app, "pre-cycle-home"));
    if (CSS[variant] !== undefined && CSS[variant] !== "") {
        await page.addStyleTag({ content: CSS[variant] });
        console.log(`Applied CSS: ${CSS[variant]}`);
    }
    if (variant === "context-close") {
        await page.addStyleTag({ content: "" }).catch(() => {});
    }

    await page.locator(`[data-project="${projectId}"]`).click();
    await page.locator('.project-panel[data-project-panel="threads"]').waitFor({ timeout: 30_000 });
    await settle(700);
    const dom = await page.evaluate(() => ({
        nodes: document.querySelectorAll("*").length,
        rows: document.querySelectorAll(".thread-row").length,
        visibleRows: [...document.querySelectorAll(".thread-row")].filter((row) => row.getClientRects().length > 0).length,
    }));
    samples.push(await sample(app, `${variant}-threads`));

    if (variant === "context-close") {
        await page.locator('[data-project-tab="context"]').click();
        await page.locator('.project-panel[data-project-panel="context"]').waitFor({ timeout: 15_000 });
        await until("the context roots", async () => (await page.locator(".project-file-row").count()) > 0, 15_000);
        await page.locator(".project-file-row", { hasText: "files" }).first().click();
        await until("a file page", async () => (await page.locator(".project-file-row").count()) >= 50, 15_000);
        await settle(600);
        samples.push(await sample(app, `${variant}-files`));
    }

    await page.locator(`[data-session="${plainSession}"]`).first().click();
    await until("the project panel to leave", async () => (await page.locator(".project-panel").count()) === 0, 15_000);
    await settle(2_000);
    samples.push(await sample(app, `${variant}-closed-2s`));

    const report = { variant, when: new Date().toISOString(), gitHead: "e51114e67", dom, projectId, samples };
    const file = join(outputDir, `variant-${variant}.json`);
    writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
    console.log(`Wrote ${file}`);
} finally {
    await trial.cleanup().catch((error) => console.error(`cleanup: ${error.message}`));
    provider.close();
}
