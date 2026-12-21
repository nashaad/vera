// Q4 option: the same panel page in an iframe of the main renderer. Checks whether the
// iframe gets its own renderer process and whether removing it returns the memory.
//
//   unset VERA_HOME; export VERA_HOME=$(mktemp -d /tmp/vera-test-home.XXXXXX)
//   node spike/q4-iframe.e2e.mjs [cycles]

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

import { startTrial } from "../clients/desktop/test/trial.mjs";
import { sample, settle, writeTrialConfig } from "./lib/measure.mjs";
import { writePanelPage } from "./lib/panel-page.mjs";

const cycles = Number(process.argv[2] ?? "1");
const outputDir = join(process.cwd(), "spike", "out");
mkdirSync(outputDir, { recursive: true });
const pageFile = writePanelPage(outputDir, { threads: 40, files: 50 });
const html = readFileSync(pageFile);
const css = readFileSync(join(outputDir, "main.css"));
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
const pages = createServer((request, response) => {
    console.log(`panel request ${request.url}`);
    if (request.url === "/panel.css") {
        response.writeHead(200, { "content-type": "text/css" });
        response.end(css.toString().replace("main.css", "panel.css"));
        return;
    }
    if (request.url === "/panel.html" || request.url === "/") {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(html.toString().replace('href="main.css"', 'href="/panel.css"'));
        return;
    }
    response.writeHead(404);
    response.end("no");
});

const trial = startTrial();
writeTrialConfig(trial.home, 1);
const rows = [];
try {
    await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
    await new Promise((resolve) => pages.listen(0, "127.0.0.1", resolve));
    writeTrialConfig(trial.home, provider.address().port);
    const app = await trial.launch({ args: ["--js-flags=--expose-gc"] });
    const page = await app.firstWindow();
    await page.waitForSelector('.app[data-sessions="0"]', { timeout: 60_000 });
    await trial.waitForHost();
    await settle(1_000);
    const base = await sample(app, "launch-fresh");
    const pageServer = await page.evaluate(async () => await window.veraDesktop.readServedPages());
    console.log(`page server pages: ${JSON.stringify(pageServer).slice(0, 300)}`);
    const url = `http://127.0.0.1:${pages.address().port}/panel.html`;
    console.log(`Panel over ${url}`);

    for (let cycle = 1; cycle <= cycles; cycle += 1) {
        const timing = await page.evaluate(async (source) => {
            const t0 = Date.now();
            const frame = document.createElement("iframe");
            frame.className = "spike-panel-frame";
            frame.src = source;
            frame.style.cssText = "position:fixed;right:0;top:80px;width:380px;height:680px;border:0;z-index:9999;background:#111";
            const loaded = new Promise((resolve) => {
                frame.addEventListener("load", () => resolve("loaded"), { once: true });
                frame.addEventListener("error", () => resolve("error"), { once: true });
                setTimeout(() => resolve("timeout"), 5_000);
            });
            document.body.appendChild(frame);
            const result = await loaded;
            const html = result === "loaded" ? frame.contentDocument?.body?.childElementCount ?? null : null;
            return { loadedMs: Date.now() - t0, result, html };
        }, url);
        await settle(600);
        const during = await sample(app, `c${cycle}-iframe-loaded`);
        rows.push({ phase: `c${cycle}-iframe-loaded`, ...timing, sample: during });

        await page.evaluate(() => {
            document.querySelector(".spike-panel-frame")?.remove();
        });
        await settle(250);
        const after = await sample(app, `c${cycle}-iframe-removed`);
        await settle(2_000);
        const after2s = await sample(app, `c${cycle}-iframe-removed-2s`);
        rows.push({ phase: `c${cycle}-iframe-removed`, sample: after, sample2s: after2s });
    }

    const report = { when: new Date().toISOString(), gitHead: "e51114e67", cycles, url, base, rows };
    const file = join(outputDir, `q4-iframe-${cycles}.json`);
    writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
    console.log(`Wrote ${file}`);
} finally {
    await trial.cleanup().catch((error) => console.error(`cleanup: ${error.message}`));
    provider.close();
    pages.close();
}
