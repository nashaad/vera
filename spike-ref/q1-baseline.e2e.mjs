// Q1: current-main baseline. Opens a project (coordinator chat in the center, Threads/Context
// in the right pane) and leaves it, measuring the main renderer and total app memory.
//
// Run from the worktree root:
//   unset VERA_HOME; export VERA_HOME=$(mktemp -d /tmp/vera-test-home.XXXXXX)
//   node spike/q1-baseline.e2e.mjs [cycles]

import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

import { streamChunk, until } from "../clients/desktop/test/faux-home.mjs";
import { startTrial } from "../clients/desktop/test/trial.mjs";
import { addSyntheticThreads, readProjectRecord, sample, seedProjectFiles, settle, writeTrialConfig } from "./lib/measure.mjs";

const cycles = Number(process.argv[2] ?? "1");
const THREADS = 40;
const FILES = 120;
const trial = startTrial();
writeTrialConfig(trial.home, 1); // port fixed after the provider listens
const outputDir = join(process.cwd(), "spike", "out");
mkdirSync(outputDir, { recursive: true });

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
    console.log(`Trial ${trial.home}, ${cycles} cycle(s), ${THREADS} threads, ${FILES} files`);
    const app = await trial.launch({ args: ["--js-flags=--expose-gc"] });
    const page = await app.firstWindow();
    await page.waitForSelector('.app[data-sessions="0"]', { timeout: 60_000 });
    await trial.waitForHost();
    console.log("App and host ready");
    const samples = [];
    samples.push(await sample(app, "launch-fresh"));

    // A plain chat to return to between cycles. Any session outside the project leaves it.
    await page.locator(".composer-input:visible").first().fill("Say hello, crow.");
    await page.locator(".composer-input:visible").first().press("Enter");
    await until("a plain session row", async () => (await page.locator("[data-session]").count()) > 0, 60_000);
    const plainSession = await page.locator("[data-session]").first().getAttribute("data-session");
    console.log(`Plain session ${plainSession}`);

    // Create a real project and start its coordinator through the same bridge the UI uses.
    const created = await page.evaluate(async () => await window.veraDesktop.projects("create", {
        title: "Crow Project", ask: "Keep the nest in order while the flock is away.",
    }));
    if (!created.ok) throw new Error(`create failed: ${JSON.stringify(created)}`);
    const projectId = created.value.id;
    const started = await page.evaluate(async (id) => await window.veraDesktop.startProjectCoordinator(id), projectId);
    if (!started.ok) throw new Error(`start coordinator failed: ${JSON.stringify(started)}`);
    console.log(`Project ${projectId}, coordinator ${started.agentId}`);
    await until("coordinator in the project record", async () => {
        try { return readProjectRecord(trial.home, projectId).sessions.length > 0; } catch { return false; }
    }, 30_000);
    const threadCount = addSyntheticThreads(trial.home, projectId, THREADS);
    seedProjectFiles(trial.home, projectId, FILES);
    console.log(`Project record now lists ${threadCount} threads`);

    // Collapse and expand Projects so the window lists the rewritten record.
    const projectsHeader = page.locator('button[data-kind="projects"]');
    await projectsHeader.click();
    await settle(300);
    await projectsHeader.click();
    await page.locator(`[data-project="${projectId}"]`).waitFor({ timeout: 45_000 });
    await settle(500);

    const firstDashboard = await page.evaluate(() => ({
        nodes: document.querySelectorAll("*").length,
        htmlLength: document.documentElement.outerHTML.length,
    }));
    console.log(`Pre-cycle home DOM: ${firstDashboard.nodes} nodes, ${firstDashboard.htmlLength} chars`);
    samples.push(await sample(app, "pre-cycle-home"));

    const leaveProject = async () => {
        await page.locator(`[data-session="${plainSession}"]`).first().click();
        await until("the project panel to leave", async () => (await page.locator(".project-panel").count()) === 0, 15_000);
    };

    for (let cycle = 1; cycle <= cycles; cycle += 1) {
        await leaveProject();
        await settle(250);
        samples.push(await sample(app, `c${cycle}-pre-open-closed`));

        await page.locator(`[data-project="${projectId}"]`).click();
        await page.locator('.project-panel[data-project-panel="threads"]').waitFor({ timeout: 30_000 });
        await settle(700);
        samples.push(await sample(app, `c${cycle}-threads`));

        await page.locator('[data-project-tab="context"]').click();
        await page.locator('.project-panel[data-project-panel="context"]').waitFor({ timeout: 15_000 });
        await until("the context roots", async () => (await page.locator(".project-file-row").count()) > 0, 15_000);
        await settle(500);
        samples.push(await sample(app, `c${cycle}-context`));

        await page.locator(".project-file-row", { hasText: "files" }).first().click();
        await until("a file page", async () => (await page.locator(".project-file-row").count()) >= 50, 15_000);
        await settle(500);
        samples.push(await sample(app, `c${cycle}-context-files`));

        const dom = await page.evaluate(() => ({
            nodes: document.querySelectorAll("*").length,
            htmlLength: document.documentElement.outerHTML.length,
            scrollContainers: document.querySelectorAll(".threads-scroll, .context-scroll, .project-file-list").length,
        }));
        console.log(`  c${cycle} open DOM: ${dom.nodes} nodes, ${dom.htmlLength} chars, ${dom.scrollContainers} scroll containers`);
        // Return to Threads, then leave, so every cycle closes from the same panel.
        await page.locator('[data-project-tab="threads"]').click();
        await page.locator('.project-panel[data-project-panel="threads"]').waitFor({ timeout: 15_000 });
        await leaveProject();
        await settle(250);
        samples.push(await sample(app, `c${cycle}-closed`));
        await settle(2_000);
        samples.push(await sample(app, `c${cycle}-closed-2s`));
    }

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
    const file = join(outputDir, `q1-baseline-${cycles}.json`);
    writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
    console.log(`Wrote ${file}`);
} finally {
    await trial.cleanup().catch((error) => console.error(`cleanup: ${error.message}`));
    provider.close();
}
