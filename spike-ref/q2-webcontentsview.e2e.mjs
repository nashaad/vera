// Q2/Q3: a WebContentsView showing a project-panel-sized page, created and destroyed
// repeatedly. Measures whether the renderer process and its memory return to the OS,
// and the cost of the second renderer (memory, time to first paint).
//
// Run from the worktree root after `bun clients/desktop/build.ts`:
//   unset VERA_HOME; export VERA_HOME=$(mktemp -d /tmp/vera-test-home.XXXXXX)
//   node spike/q2-webcontentsview.e2e.mjs [cycles]

import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

import { startTrial } from "../clients/desktop/test/trial.mjs";
import { sample, settle, writeTrialConfig } from "./lib/measure.mjs";
import { writePanelPage } from "./lib/panel-page.mjs";

const cycles = Number(process.argv[2] ?? "1");
const outputDir = join(process.cwd(), "spike", "out");
mkdirSync(outputDir, { recursive: true });
const pageFile = writePanelPage(outputDir, { threads: 40, files: 50 });
console.log(`Panel page ${pageFile}`);

const trial = startTrial();
writeTrialConfig(trial.home, 1);
const provider = createServer((request, response) => {
    request.resume();
    if (request.method === "GET" && request.url.endsWith("/models")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: [{ id: "crow-0" }] }));
        return;
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end("data: [DONE]\n\n");
});

const rows = [];

try {
    await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
    writeTrialConfig(trial.home, provider.address().port);
    const app = await trial.launch({ args: ["--js-flags=--expose-gc"] });
    const page = await app.firstWindow();
    await page.waitForSelector('.app[data-sessions="0"]', { timeout: 60_000 });
    await trial.waitForHost();
    await settle(1_000);

    const base = await sample(app, "launch-fresh");

    const boundsResult = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getContentBounds());
    const bounds = { x: Math.max(0, boundsResult.width - 420), y: 80, width: 380, height: Math.max(400, boundsResult.height - 120) };
    console.log(`View bounds ${JSON.stringify(bounds)}`);

    const createEmpty = async () => app.evaluate(async ({ WebContentsView, BrowserWindow }, target) => {
        const win = BrowserWindow.getAllWindows()[0];
        const t0 = Date.now();
        // A named in-memory session: the app's default-session request gate blocks every second
        // top-level web contents, so the spike must live outside it. This is itself a finding.
        const view = new WebContentsView({ webPreferences: { partition: "spike-panel", sandbox: true, contextIsolation: true, nodeIntegration: false } });
        win.contentView.addChildView(view);
        view.setBounds(target);
        globalThis.__spikeView = view;
        // about:blank can finish before a did-finish-load listener is attached; loadURL's promise cannot.
        await view.webContents.loadURL("about:blank");
        return { pid: view.webContents.getOSProcessId(), createdMs: Date.now() - t0 };
    }, bounds);

    const loadPanel = async (file) => app.evaluate(async ({ BrowserWindow }, payload) => {
        const view = globalThis.__spikeView;
        if (view === undefined) throw new Error("No spike view.");
        const t0 = Date.now();
        await view.webContents.loadFile(payload.file);
        const loadedAt = Date.now();
        await view.webContents.executeJavaScript("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
        const paintedAt = Date.now();
        const paints = await view.webContents.executeJavaScript("performance.getEntriesByType('paint').map((entry) => ({ name: entry.name, startTime: entry.startTime }))");
        const firstPaint = await view.webContents.executeJavaScript("performance.timeOrigin + (performance.getEntriesByType('paint')[0]?.startTime ?? performance.now())");
        return {
            pid: view.webContents.getOSProcessId(),
            bounds: BrowserWindow.getAllWindows()[0].getContentBounds(),
            loadMs: loadedAt - t0,
            framesMs: paintedAt - loadedAt,
            firstPaintSinceCreateMs: firstPaint - t0,
            paints,
        };
    }, { file });

    const destroyView = async () => app.evaluate(async ({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0];
        const view = globalThis.__spikeView;
        if (view === undefined) return null;
        const pid = view.webContents.getOSProcessId();
        win.contentView.removeChildView(view);
        view.webContents.close();
        globalThis.__spikeView = undefined;
        return { pid };
    });

    const viewRenderer = (sampleEntry, pid) => sampleEntry.metrics.find((entry) => entry.pid === pid) ?? null;
    const processAlive = (entry, pid) => entry.metrics.some((metric) => metric.pid === pid);

    // One empty view: the cost of a second renderer that has painted nothing.
    const empty = await createEmpty();
    await settle(1_000);
    const emptySample = await sample(app, "empty-view");
    rows.push({ phase: "empty-view", ...empty, renderer: viewRenderer(emptySample, empty.pid), sample: emptySample });
    await destroyView();
    await settle(1_000);
    const afterEmpty = await sample(app, "empty-destroyed");
    rows.push({ phase: "empty-destroyed", rendererAlive: processAlive(afterEmpty, empty.pid), sample: afterEmpty });

    for (let cycle = 1; cycle <= cycles; cycle += 1) {
        const created = await createEmpty();
        const loaded = await loadPanel(pageFile);
        await settle(600);
        const during = await sample(app, `c${cycle}-view-loaded`);
        rows.push({ phase: `c${cycle}-view-loaded`, ...created, ...loaded, renderer: viewRenderer(during, loaded.pid), sample: during });

        await app.evaluate(async () => { await globalThis.__spikeView?.webContents.executeJavaScript("window.showPanel('context')"); });
        await settle(600);
        const context = await sample(app, `c${cycle}-view-context`);
        rows.push({ phase: `c${cycle}-view-context`, ...loaded, renderer: viewRenderer(context, loaded.pid), sample: context });

        const destroyed = await destroyView();
        await settle(250);
        const after = await sample(app, `c${cycle}-destroyed`);
        await settle(2_000);
        const after2s = await sample(app, `c${cycle}-destroyed-2s`);
        rows.push({
            phase: `c${cycle}-destroyed`,
            destroyedPid: destroyed.pid,
            rendererAlive: processAlive(after, destroyed.pid),
            rendererAlive2s: processAlive(after2s, destroyed.pid),
            sample: after,
            sample2s: after2s,
        });
    }

    // Upper bound for a real project-panel entry: the full UI bundle in the second renderer.
    const appBundle = join(process.cwd(), "clients", "desktop", "dist", "renderer", "index.html");
    const createdBundle = await createEmpty();
    const loadedBundle = await loadPanel(appBundle).catch((error) => ({ error: error.message }));
    await settle(1_000);
    const bundleSample = await sample(app, "app-bundle-loaded");
    rows.push({ phase: "app-bundle", ...createdBundle, ...loadedBundle, renderer: loadedBundle.pid === undefined ? null : viewRenderer(bundleSample, loadedBundle.pid), sample: bundleSample });
    await destroyView();
    await settle(800);
    rows.push({ phase: "app-bundle-destroyed", sample: await sample(app, "app-bundle-destroyed") });

    const final = await sample(app, "final");
    const report = {
        when: new Date().toISOString(),
        gitHead: "e51114e67",
        cycles,
        pageFile,
        bounds,
        base,
        final,
        rows,
    };
    const file = join(outputDir, `q2-webcontentsview-${cycles}.json`);
    writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
    console.log(`Wrote ${file}`);
} finally {
    await trial.cleanup().catch((error) => console.error(`cleanup: ${error.message}`));
    provider.close();
}
