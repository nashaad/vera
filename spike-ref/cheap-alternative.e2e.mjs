// Cheap alternative: after real project cycles, try releasing the retained main-renderer
// memory from inside and from the main process, measuring each lever separately.
//
//   unset VERA_HOME; export VERA_HOME=$(mktemp -d /tmp/vera-test-home.XXXXXX)
//   node spike/cheap-alternative.e2e.mjs [cycles]

import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

import { streamChunk, until } from "../clients/desktop/test/faux-home.mjs";
import { startTrial } from "../clients/desktop/test/trial.mjs";
import { addSyntheticThreads, readProjectRecord, sample, seedProjectFiles, settle, writeTrialConfig } from "./lib/measure.mjs";

const cycles = Number(process.argv[2] ?? "3");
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

try {
    await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
    writeTrialConfig(trial.home, provider.address().port);
    const app = await trial.launch({ args: ["--js-flags=--expose-gc"] });
    const page = await app.firstWindow();
    await page.waitForSelector('.app[data-sessions="0"]', { timeout: 60_000 });
    await trial.waitForHost();
    const samples = [];
    samples.push(await sample(app, "launch-fresh"));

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
    if (!started.ok) throw new Error(`start coordinator failed: ${JSON.stringify(started)}`);
    await until("coordinator in the project record", async () => {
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
    samples.push(await sample(app, "pre-cycle-home"));
    const cdp = await app.context().newCDPSession(page);

    const openProject = async () => {
        await page.locator(`[data-project="${projectId}"]`).click();
        await page.locator('.project-panel[data-project-panel="threads"]').waitFor({ timeout: 30_000 });
        await page.locator('[data-project-tab="context"]').click();
        await page.locator('.project-panel[data-project-panel="context"]').waitFor({ timeout: 15_000 });
        await until("the context roots", async () => (await page.locator(".project-file-row").count()) > 0, 15_000);
        await page.locator(".project-file-row", { hasText: "files" }).first().click();
        await until("a file page", async () => (await page.locator(".project-file-row").count()) >= 50, 15_000);
        await settle(500);
    };
    const leaveProject = async () => {
        await page.locator(`[data-session="${plainSession}"]`).first().click();
        await until("the project panel to leave", async () => (await page.locator(".project-panel").count()) === 0, 15_000);
    };

    for (let cycle = 1; cycle <= cycles; cycle += 1) {
        await openProject();
        samples.push(await sample(app, `c${cycle}-open`));
        await leaveProject();
        await settle(500);
        samples.push(await sample(app, `c${cycle}-closed`));
        await cdp.send("HeapProfiler.collectGarbage");
        await settle(500);
        samples.push(await sample(app, `c${cycle}-closed-gc`));
    }

    // Let idle timers and V8's idle GC have their turn before any intervention.
    await settle(10_000);
    samples.push(await sample(app, "idle-10s"));

    await cdp.send("HeapProfiler.collectGarbage");
    await settle(700);
    samples.push(await sample(app, "after-cdp-collectGarbage"));

    const gcResult = await page.evaluate(() => {
        if (typeof globalThis.gc !== "function") return "unavailable";
        globalThis.gc();
        return "ran";
    });
    await settle(700);
    samples.push(await sample(app, `after-window-gc-${gcResult}`));

    const caches = await app.evaluate(async ({ session }) => {
        await session.defaultSession.clearCache();
        await session.defaultSession.clearCodeCaches({});
        return "cleared";
    });
    await settle(700);
    samples.push(await sample(app, `after-${caches}`));

    await cdp.send("Page.setWebLifecycleState", { state: "frozen" });
    await settle(1_000);
    samples.push(await sample(app, "frozen"));
    await cdp.send("Page.setWebLifecycleState", { state: "active" });
    await settle(700);
    samples.push(await sample(app, "thawed"));

    // Upper bound: restarting the renderer itself. Destructive, last.
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".app", { timeout: 45_000 });
    await settle(3_000);
    samples.push(await sample(app, "after-window-reload"));

    const report = {
        when: new Date().toISOString(),
        gitHead: "e51114e67",
        cycles,
        threads: THREADS,
        files: FILES,
        projectId,
        plainSession,
        samples,
    };
    const file = join(outputDir, `cheap-alternative-${cycles}.json`);
    writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
    console.log(`Wrote ${file}`);
} finally {
    await trial.cleanup().catch((error) => console.error(`cleanup: ${error.message}`));
    provider.close();
}
