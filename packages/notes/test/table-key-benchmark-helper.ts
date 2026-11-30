import { loadavg } from "node:os";
import { join, resolve } from "node:path";
import type { Page } from "playwright-core";
import type {} from "./table-key-benchmark-entry";

interface BenchmarkBundles {
    baseline: string;
    current: string;
}

interface BenchmarkOptions {
    page: Page;
    baselineRoot: string;
    serveBundles: (bundles: BenchmarkBundles) => Promise<{ baseline: string; current: string }>;
}

interface Scenario {
    name: string;
    text: string;
    grids: number;
}

const warmup = 10;
const samples = 50;
const key = "a";

function scenario(bytes: number, grids: number): Scenario {
    const table = ["| Bird | Link |", "| --- | --- |", ...Array.from({ length: 199 }, (_, index) => `| Crow${index} | sail |`)].join("\n");
    const prefix = `Outside text.\n\n${Array.from({ length: grids }, () => table).join("\n\n")}\n\n`;
    const filler = "A quiet line of note text for the typing benchmark.\n";
    const remaining = bytes - prefix.length;
    if (remaining < 0) throw new Error("Scenario exceeds target size");
    const text = prefix + filler.repeat(Math.ceil(remaining / filler.length)).slice(0, remaining);
    return { name: `${bytes / 1024} KiB, ${grids} grids of 200 rows`, text, grids };
}

async function build(root: string): Promise<string> {
    const entry = join(import.meta.dir, "table-key-benchmark-entry.ts");
    const source = join(resolve(root), "packages/notes/src/index.ts");
    const result = await Bun.build({
        entrypoints: [entry],
        target: "browser",
        plugins: [{
            name: "benchmark-source-root",
            setup(builder) {
                builder.onResolve({ filter: /^\.\.\/src\/index$/ }, () => ({ path: source }));
            },
        }],
    });
    if (!result.success || !result.outputs[0]) throw new Error(`Benchmark bundle failed: ${result.logs.join("\n")}`);
    return result.outputs[0].text();
}

function percentile(values: number[], fraction: number): number {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.ceil(sorted.length * fraction) - 1]!;
}

async function measure(page: Page, input: Scenario, location: "outside" | "cell", version: "baseline" | "current") {
    await page.evaluate(({ text }) => window.tableKeyBenchmark.mount(text, 0), { text: input.text });
    if (location === "cell") {
        const cell = page.locator(".cm-note-table-grid tr").nth(1).locator("td").first();
        await cell.click({ timeout: 30_000 });
        await page.keyboard.press("End");
    }
    await page.evaluate(() => {
        const frames: number[] = [];
        (window as unknown as { tableKeyFrames: number[] }).tableKeyFrames = frames;
        document.addEventListener("keydown", event => {
            if (event.key !== "a") return;
            const start = performance.now();
            const index = frames.length;
            frames.push(-1);
            requestAnimationFrame(() => { frames[index] = performance.now() - start; });
        }, true);
    });
    const times: number[] = [];
    for (let index = 0; index < warmup + samples; index++) {
        const start = performance.now();
        await page.keyboard.press(key);
        const elapsed = performance.now() - start;
        if (index >= warmup) times.push(elapsed);
    }
    const expected = location === "outside"
        ? key.repeat(warmup + samples) + input.text
        : input.text.replace("Crow0", `Crow0${key.repeat(warmup + samples)}`);
    const actual = await page.evaluate(() => window.tableKeyBenchmark.text());
    const textMatched = actual === expected;
    if (!textMatched && version === "current") {
        const index = Math.max(0, expected.indexOf("Crow0") - 10);
        throw new Error(`${input.name}: ${location} keys did not land as expected: ${JSON.stringify({ expected: expected.slice(index, index + 100), actual: actual.slice(index, index + 100) })}`);
    }
    await page.waitForFunction(count => {
        const frames = (window as unknown as { tableKeyFrames: number[] }).tableKeyFrames;
        return frames.length === count && frames.every(value => value >= 0);
    }, warmup + samples);
    const frames = await page.evaluate(count => (window as unknown as { tableKeyFrames: number[] }).tableKeyFrames.slice(count), warmup);
    const sorted = [...times].sort((a, b) => a - b);
    const middle = sorted.length / 2;
    return { medianMs: (sorted[middle - 1]! + sorted[middle]!) / 2, p95Ms: percentile(times, 0.95), nextFrameMedianMs: percentile(frames, 0.5), nextFrameP95Ms: percentile(frames, 0.95), textMatched, addedCharacters: actual.length - input.text.length };
}

export async function runTableKeyBenchmark(options: BenchmarkOptions): Promise<void> {
    if (process.env.NOTES_TABLE_KEY_BENCHMARK !== "1") return;
    const bundles = {
        baseline: await build(options.baselineRoot),
        current: await build(resolve(import.meta.dir, "../../..")),
    };
    const urls = await options.serveBundles(bundles);
    const scenarios = [scenario(700 * 1024, 1), scenario(1024 * 1024, 2)];
    console.log(JSON.stringify({
        benchmark: "table key dispatch",
        method: "Wall time around each Playwright keyboard.press includes browser dispatch and protocol round trips. Next-frame time runs from keydown to requestAnimationFrame, before paint. Full document verification occurs after each series.",
        warmupKeys: warmup,
        samplesPerSeries: samples,
        loadAverageBefore: loadavg(),
        baselineRoot: resolve(options.baselineRoot),
    }));
    const failures: string[] = [];
    for (const input of scenarios) {
        for (const location of ["outside", "cell"] as const) {
            const results: Record<string, { medianMs: number; p95Ms: number; nextFrameMedianMs: number; nextFrameP95Ms: number; textMatched: boolean; addedCharacters: number }> = {};
            for (const version of ["baseline", "current"] as const) {
                await options.page.goto(urls[version]);
                await options.page.waitForFunction(() => !!window.tableKeyBenchmark);
                results[version] = await measure(options.page, input, location, version);
            }
            const ratio = results.current!.medianMs / results.baseline!.medianMs;
            console.log(JSON.stringify({ scenario: input.name, bytes: input.text.length, grids: input.grids, location, results, medianRatioCurrentToBaseline: ratio, loadAverage: loadavg() }));
            if (input.grids === 1 && location === "outside" && ratio > 1.1) failures.push(`Outside typing ratio ${ratio} exceeded 1.1`);
            if (input.grids === 1 && location === "cell" && (results.current!.medianMs >= 16 || results.current!.nextFrameMedianMs >= 16)) failures.push("Cell key median exceeded 16 ms");
        }
    }
    if (failures.length > 0) throw new Error(failures.join("; "));
}
