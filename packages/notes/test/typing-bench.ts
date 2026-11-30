import { loadavg } from "node:os";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";

const browserPath = process.env.NOTES_TEST_BROWSER;
if (!browserPath) throw new Error("Set NOTES_TEST_BROWSER to a Chromium executable");
const output = process.env.NOTES_BENCH_OUT;
if (!output) throw new Error("Set NOTES_BENCH_OUT to an output directory");
const smoke = process.argv.includes("--smoke");
const soak = process.argv.includes("--soak");
const count = smoke ? 1 : 50;
const warmup = smoke ? 0 : 10;
const only = process.argv.find(value => value.startsWith("--fixture="))?.slice(10);
const sizes = ["10k", "100k", "700k-rich", "1m", "200k-line"] as const;
type FixtureName = typeof sizes[number];
if (only && !sizes.includes(only as FixtureName)) throw new Error(`Unknown fixture: ${only}`);

function fixture(name: FixtureName): string {
    if (name === "200k-line") return "a".repeat(200 * 1024);
    const size = name === "10k" ? 10 * 1024 : name === "100k" ? 100 * 1024 : name === "700k-rich" ? 700 * 1024 : 1024 * 1024;
    let prefix = "";
    if (name === "700k-rich") {
        const blocks: string[] = [];
        for (let i = 0; i < 1000; i++) {
            if (i % 25 === 0) blocks.push(`# Heading ${i}\n\n- Sail to the harbor\n- Find the crow\n`);
            blocks.push(`A paragraph with [link ${i}](https://example.com/${i}) and [[Harbor ${i}]].\n\n`);
            if (i < 30) blocks.push(`\`\`\`javascript\nconst crow${i} = ${i};\n\`\`\`\n\n`);
            if (i < 20) blocks.push(`| Ship | Cargo |\n| --- | --- |\n| Crow | Gold ${i} |\n\n`);
            if (i < 20) blocks.push(`![[Harbor ${i}]]\n\n`);
        }
        prefix = blocks.join("");
    }
    const paragraph = "The crow sails across the quiet harbor with a map and a chest of gold.\nA lantern marks the narrow passage toward the shore.\n\n";
    return (prefix + paragraph.repeat(Math.ceil((size - prefix.length) / paragraph.length))).slice(0, size);
}

function stats(values: number[]) {
    const sorted = [...values].sort((a, b) => a - b);
    const at = (p: number) => sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)];
    return { median: at(0.5), p95: at(0.95), worst: sorted.at(-1), samples: sorted.length };
}

await mkdir(output, { recursive: true });
const build = await Bun.build({ entrypoints: ["packages/notes/test/typing-bench-entry.ts"], target: "browser", sourcemap: "inline" });
if (!build.success || !build.outputs[0]) throw new Error(`Bundle failed: ${build.logs.join("\n")}`);
const bundle = await build.outputs[0].text();
await writeFile(join(output, "bundle.js"), bundle);
const css = await Bun.file("clients/annex/styles.css").text();
let text = "";
let rev = 1;
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const path = new URL(request.url).pathname.split("/").pop();
    if (path === "bundle.js") return new Response(bundle, { headers: { "content-type": "text/javascript" } });
    if (path === "styles.css") return new Response(css, { headers: { "content-type": "text/css" } });
    if (path === "") return new Response(`<!doctype html><link rel="stylesheet" href="/styles.css"><div id="root"></div><script type="module">import {mount} from '/bundle.js'; mount(document.querySelector('#root'),{api:'/api/',desktop:{setContextProvider(){},subscribeDraftAvailability(cb){cb(false);return ()=>{}},offerDraft(){},openPage(){},saveFile(){}}});</script>`, { headers: { "content-type": "text/html" } });
    const body = request.method === "POST" ? await request.json() as Record<string, unknown> : {};
    if (path === "save") {
        if (typeof body.text !== "string") return Response.json({ error: "invalid text" }, { status: 400 });
        text = body.text;
        return Response.json({ rev: ++rev, merged: false, patch: null, conflicts: [], ids: {}, broken_links: [], broken_links_total: 0 });
    }
    const data: Record<string, unknown> = {
        list: { notes: [{ id: "source", title: "Voyage notes", updatedAt: 1 }], next_cursor: null },
        read: body.id === "source" ? { rev, title: "Voyage notes", text } : { rev: 1, title: "Harbor", text: "Harbor text" },
        conflicts: { conflicts: [], next_before: null }, backlinks: { backlinks: [], next_cursor: null },
        "broken-links": { links: [], next_cursor: null }, head: { rev, title: body.id === "source" ? "Voyage notes" : "Harbor", image_version: 0, conflict_version: "0" },
        editors: { pages: [], nextOffset: null }, "editor-default": { editor: null },
        "resolve-link": { status: "resolved", id: "target", title: "Harbor", rev: 1, block_id: null, paragraph: null, text: "Harbor text" },
    };
    return path && path in data ? Response.json(data[path]) : Response.json({ error: path }, { status: 404 });
} });
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
    browser = await chromium.launch({ executablePath: browserPath, headless: true });
    const results: unknown[] = [];
    for (const name of sizes.filter(value => !only || value === only)) {
        text = fixture(name);
        const fixtureBytes = Buffer.byteLength(text);
        rev = 1;
        const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
        try {
            const page = await context.newPage();
            const cdp = await context.newCDPSession(page);
            await page.addInitScript(() => {
                const state = { start: 0, frame: 0, dispatch: 0, tasks: [] as Array<{ start: number; duration: number }> };
                (window as any).__bench = state;
                new PerformanceObserver(list => {
                    for (const item of list.getEntries()) state.tasks.push({ start: item.startTime, duration: item.duration });
                }).observe({ type: "longtask", buffered: true });
                document.addEventListener("keydown", () => {
                    state.start = performance.now();
                    state.frame = 0;
                    state.dispatch = 0;
                    requestAnimationFrame(() => { state.frame = performance.now() - state.start; });
                }, true);
            });
            await page.goto(`http://127.0.0.1:${server.port}/`);
            const opening = performance.now();
            await page.getByRole("button", { name: "Voyage notes" }).click();
            try {
                await page.waitForFunction(length => {
                    const view = (window as any).__notesBenchMain();
                    return view && view.state.doc.length === length;
                }, text.length, { timeout: 10_000 });
            } catch (error) {
                const details = await page.evaluate(() => ({
                    error: document.querySelector('[role="alert"]')?.textContent,
                    editors: [...document.querySelectorAll(".cm-content")].map(element => {
                        const view = (window as any).__notesBenchFind(element);
                        return { length: view?.state.doc.length, readOnly: view?.state.readOnly, html: element.outerHTML.slice(0, 200) };
                    }),
                }));
                throw new Error(`Main editor did not open: ${JSON.stringify(details)}`, { cause: error });
            }
            await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
            const openingMs = performance.now() - opening;
            await cdp.send("HeapProfiler.collectGarbage");
            const heap = await cdp.send("Runtime.getHeapUsage");
            await cdp.send("Profiler.enable");
            await cdp.send("Profiler.start");
            const measurements: unknown[] = [];
            for (const position of ["start", "middle", "end"] as const) {
                for (const action of ["type", "enter", "backspace", "caret", "select-all"] as const) {
                    const dispatch: number[] = [];
                    const frames: number[] = [];
                    const rendererDispatch: number[] = [];
                    const keyLongTaskCounts: number[] = [];
                    const keyLongTaskDurations: number[] = [];
                    for (let i = 0; i < count + warmup; i++) {
                        const beforeEditor = await page.evaluate(({ position, action }) => {
                            const view = (window as any).__notesBenchMain();
                            if (!view) throw new Error("CodeMirror view not found");
                            if (!view.__benchWrapped) {
                                const original = view.dispatch.bind(view);
                                view.dispatch = (...args: unknown[]) => {
                                    const start = performance.now();
                                    try { return original(...args); } finally { (window as any).__bench.dispatch += performance.now() - start; }
                                };
                                view.__benchWrapped = true;
                            }
                            const length = view.state.doc.length;
                            let pos = position === "start" ? 0 : position === "middle" ? Math.floor(length / 2) : length;
                            if (action === "backspace" && pos === 0) pos = 1;
                            if (action === "caret" && pos === length) pos = Math.max(0, length - 1);
                            view.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
                            view.focus();
                            return { length, position: pos, readOnly: view.state.readOnly, hasFocus: view.hasFocus, activeElement: document.activeElement?.className };
                        }, { position, action });
                        if (!beforeEditor.hasFocus || beforeEditor.readOnly) throw new Error(`Target editor is not focused and editable: ${JSON.stringify(beforeEditor)}`);
                        await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
                        const before = performance.now();
                        if (action === "type") await page.keyboard.type("x");
                        else if (action === "enter") await page.keyboard.press("Enter");
                        else if (action === "backspace") await page.keyboard.press("Backspace");
                        else if (action === "caret") await page.keyboard.press("ArrowRight");
                        else await page.keyboard.press(`${process.platform === "darwin" ? "Meta" : "Control"}+A`);
                        const elapsed = performance.now() - before;
                        await page.waitForFunction(() => (window as any).__bench.frame > 0);
                        await page.evaluate(() => new Promise<void>(resolve => setTimeout(resolve, 0)));
                        const sample = await page.evaluate(() => {
                            const view = (window as any).__notesBenchMain();
                            const bench = (window as any).__bench as { start: number; frame: number; dispatch: number; tasks: Array<{ start: number; duration: number }> };
                            const end = bench.start + bench.frame;
                            const longTasks = bench.tasks.filter(task => task.start < end && task.start + task.duration > bench.start).map(task => task.duration);
                            return { frame: bench.frame, dispatch: bench.dispatch, longTasks, length: view?.state.doc.length, head: view?.state.selection.main.head, from: view?.state.selection.main.from, to: view?.state.selection.main.to };
                        });
                        if (action === "type" && sample.length !== beforeEditor.length + 1) throw new Error(`Typing did not edit the target document: ${JSON.stringify({ beforeEditor, sample })}`);
                        if (action === "enter" && sample.length !== beforeEditor.length + 1) throw new Error(`Enter did not edit the target document: ${JSON.stringify({ beforeEditor, sample })}`);
                        if (action === "backspace" && sample.length !== beforeEditor.length - 1) throw new Error(`Backspace did not edit the target document: ${JSON.stringify({ beforeEditor, sample })}`);
                        if (action === "caret" && sample.head !== beforeEditor.position + 1) throw new Error(`Caret did not move in the target document: ${JSON.stringify({ beforeEditor, sample })}`);
                        if (action === "select-all" && (sample.from !== 0 || sample.to !== beforeEditor.length)) throw new Error(`Select all did not select the target document: ${JSON.stringify({ beforeEditor, sample })}`);
                        if (action === "type" || action === "enter" || action === "backspace") {
                            const restored = await page.evaluate(() => {
                                const undone = (window as any).__notesBenchUndo();
                                const view = (window as any).__notesBenchMain();
                                return { undone, length: view.state.doc.length };
                            });
                            if (!restored.undone || restored.length !== beforeEditor.length) throw new Error(`Undo did not restore the fixture: ${JSON.stringify({ beforeEditor, sample, restored })}`);
                        }
                        if (i >= warmup) {
                            dispatch.push(elapsed);
                            frames.push(sample.frame);
                            rendererDispatch.push(sample.dispatch);
                            keyLongTaskCounts.push(sample.longTasks.length);
                            keyLongTaskDurations.push(...sample.longTasks);
                        }
                    }
                    measurements.push({
                        position, action,
                        rendererDispatchMs: stats(rendererDispatch),
                        dispatchRoundTripMs: stats(dispatch),
                        keydownToNextFrameMs: stats(frames),
                        longTasks: {
                            count: keyLongTaskCounts.reduce((sum, value) => sum + value, 0),
                            perKey: stats(keyLongTaskCounts),
                            durationsMs: keyLongTaskDurations.length ? stats(keyLongTaskDurations) : null,
                        },
                    });
                }
            }
            const profile = await cdp.send("Profiler.stop");
            await writeFile(join(output, `${name}.cpuprofile`), JSON.stringify(profile.profile));
            const tasks = await page.evaluate(() => [...(window as any).__bench.tasks] as Array<{ start: number; duration: number }>);
            let editingSoak: unknown;
            if (soak && name === "700k-rich") {
                const original = await page.evaluate(() => (window as any).__notesBenchMain().state.doc.toString() as string);
                await cdp.send("HeapProfiler.collectGarbage");
                const before = await cdp.send("Runtime.getHeapUsage");
                const started = performance.now();
                await page.evaluate(() => (window as any).__notesBenchSoak());
                const editMs = performance.now() - started;
                const editedLength = await page.evaluate(() => (window as any).__notesBenchMain().state.doc.length as number);
                if (editedLength !== original.length + 2000) throw new Error(`Expected 2000 inserted characters, got ${editedLength - original.length}`);
                await cdp.send("HeapProfiler.collectGarbage");
                const after = await cdp.send("Runtime.getHeapUsage");
                let undos = 0;
                let length = editedLength;
                while (length > original.length && undos < 2000) {
                    await page.keyboard.press(`${process.platform === "darwin" ? "Meta" : "Control"}+Z`);
                    length = await page.evaluate(() => (window as any).__notesBenchMain().state.doc.length as number);
                    undos++;
                }
                const restored = await page.evaluate(() => (window as any).__notesBenchMain().state.doc.toString() as string);
                if (restored !== original) throw new Error(`Undo did not restore the document after ${undos} steps`);
                await cdp.send("HeapProfiler.collectGarbage");
                const afterUndo = await cdp.send("Runtime.getHeapUsage");
                const soakTasks = await page.evaluate((offset: number) => ((window as any).__bench.tasks as Array<{ start: number; duration: number }>).slice(offset), tasks.length);
                editingSoak = { edits: 2000, editMs, undos, undoRestored: true, heapBefore: before, heapAfter: after, heapAfterUndo: afterUndo, longTasks: { count: soakTasks.length, durationsMs: soakTasks.map(task => task.duration) } };
            }
            results.push({ fixture: name, bytes: fixtureBytes, openingMs, heapAfterGc: heap, editingSoak, longTasks: { count: tasks.length, durationsMs: tasks.map(task => task.duration) }, measurements });
        } finally { await context.close(); }
    }
    const report = { timestamp: new Date().toISOString(), loadavg: loadavg(), browser: browser.version(), viewport: [1280, 900], warmup, count, notes: "Renderer dispatch sums CodeMirror view.dispatch calls during the key event; round trip includes Playwright overhead. Next frame starts at keydown. Fake API, real Notes page. CPU profile covers measured actions and setup between actions.", results };
    await writeFile(join(output, "results.json"), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
} finally {
    try { await browser?.close(); } finally { server.stop(true); }
}
