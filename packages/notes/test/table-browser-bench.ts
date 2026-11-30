import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir, loadavg } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import type {} from "./table-browser-entry";

const browserPath = process.env.NOTES_TEST_BROWSER;
if (!browserPath) throw new Error("Set NOTES_TEST_BROWSER to a Chromium executable");
const entry = process.env.NOTES_BENCH_ENTRY ?? join(import.meta.dir, "table-browser-entry.ts");
const build = await Bun.build({ entrypoints: [entry], target: "browser" });
if (!build.success || !build.outputs[0]) throw new Error(`Bundle failed: ${build.logs.join("\n")}`);
const bundle = await build.outputs[0].text();
const profile = await mkdtemp(join(tmpdir(), "notes-table-bench-"));
let server: ReturnType<typeof Bun.serve> | undefined;
let context: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | undefined;
try {
    server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
        if (new URL(request.url).pathname === "/bundle.js") return new Response(bundle, { headers: { "content-type": "text/javascript" } });
        return new Response('<!doctype html><div id="editor"></div><script type="module" src="/bundle.js"></script>', { headers: { "content-type": "text/html" } });
    } });
    context = await chromium.launchPersistentContext(profile, { executablePath: browserPath, headless: true });
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${server.port}/`);
    await page.waitForFunction(() => !!window.tableTest);
    const rows = Array.from({ length: 199 }, (_, index) => `| crow ${index} | gold |`).join("\n");
    const table = `| Name | Value |\n| --- | --- |\n${rows}`;
    const line = `${"A".repeat(100)}\n`;
    const padding = line.repeat(Math.floor((700 * 1024 - table.length) / line.length));
    const text = `start\n${table}\n\n${padding}`;
    await page.evaluate(value => window.tableTest.mount(value), text);
    await page.evaluate(() => window.tableTest.select(2));
    await page.locator(".cm-content").focus();
    async function measure() {
        const samples: number[] = [];
        for (let i = 0; i < 60; i++) {
            const start = performance.now();
            await page.keyboard.type("x");
            await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
            const elapsed = performance.now() - start;
            if (i >= 10) samples.push(elapsed);
        }
        samples.sort((a, b) => a - b);
        return samples[Math.floor(samples.length / 2)] ?? 0;
    }
    const outside = await measure();
    const grid = page.locator(".cm-note-table-grid td").first();
    let inside: number | null = null;
    if (await grid.count()) {
        await grid.click();
        await page.locator(".cm-note-table-input:focus").waitFor();
        inside = await measure();
    }
    console.log(JSON.stringify({ entry, bytes: new TextEncoder().encode(text).length, rows: 200, loadavg: loadavg(), outsideMedianMs: outside, insideMedianMs: inside, samples: 50, warmup: 10 }, null, 2));
} finally {
    try { await context?.close(); } finally {
        server?.stop(true);
        await rm(profile, { recursive: true, force: true });
    }
}
