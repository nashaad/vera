// Helpers for arc-home.e2e.mjs: a scripted provider, seeded tasks, window fitting, overflow probes and memory samples.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { join } from "node:path";

import { streamChunk } from "./faux-home.mjs";

export const SUMMARY = "Four tasks form one chain, and most open work has no priority.";
export const SEED_COUNT = 40;

export function settle(ms = 400) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

// Answers as a stream. `hold` keeps the answer back until release() or until the caller hangs up.
export async function startProvider() {
    const state = { mode: "answer", answer: "", gate: null, open: null, lastRequest: "" };
    const server = createServer((request, response) => {
        if (request.method === "GET" && request.url.endsWith("/models")) {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify({ data: [{ id: "crow-0" }] }));
            return;
        }
        let sent = "";
        request.setEncoding("utf8").on("data", (part) => { sent += part; });
        request.on("end", () => {
            state.lastRequest = sent;
            reply(state, response);
        });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    return {
        port: server.address().port,
        state,
        hold() {
            state.gate = new Promise((resolve) => { state.open = resolve; });
            state.mode = "hold";
        },
        release() {
            state.mode = "answer";
            state.open?.();
        },
        close() {
            server.close();
        },
    };
}

async function reply(state, response) {
    if (state.mode === "error") {
        response.writeHead(500, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "The provider refused the request." } }));
        return;
    }
    if (state.mode === "hold") await Promise.race([state.gate, new Promise((resolve) => response.once("close", resolve))]);
    if (response.destroyed) return;
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write(streamChunk("crow-0", { content: state.answer }));
    response.write(streamChunk("crow-0", {}, "stop"));
    response.end("data: [DONE]\n\n");
}

// Indexes into the tasks seeded without a priority, with the priority each proposal asks for.
const URGENT = [[0, 1], [1, 2], [5, 1], [6, 2]];
const ROUTINE = [[2, 3], [3, 4], [4, 5]];

// The proposals the scripted report makes: P1 and P2 in one group, P3 to P5 in the other.
export function proposalsFor({ noPriority }) {
    const proposal = ([index, priority]) => ({ taskId: noPriority[index], priority, reason: `Proposed for P${priority}.` });
    return { urgent: URGENT.map(proposal), routine: ROUTINE.map(proposal) };
}

export function answerFor(seed) {
    const { chain } = seed;
    const { urgent, routine } = proposalsFor(seed);
    return JSON.stringify({
        summary: SUMMARY,
        warnings: [
            { kind: "recurring_failure", title: "Chain stalls at its base", explanation: "The chain waits on its first task.", taskIds: chain },
            { kind: "uneven_progress", title: "Priorities are uneven", explanation: "Few tasks carry a priority.", taskIds: [chain[3]] },
        ],
        links: [],
        related: [{ taskIds: [chain[1], chain[2]], reason: "Both sit in the chain." }],
        suggestions: [
            { taskId: chain[0], title: "Finish the base task", reason: "The chain waits on it." },
            { taskId: chain[1], title: "Split the middle task", reason: "It holds two steps." },
            { taskId: null, title: "Name an owner for the base task", reason: "Nothing covers it yet." },
        ],
        proposedPriorities: [...urgent, ...routine],
    });
}

// Runs the CLI with the same HOME and dev settings as the app, so both reach one host.
export function makeArc(trial, devInstance) {
    const cli = join(trial.root, "clients", "cli", "main.ts");
    const bun = execFileSync("which", ["bun"], { encoding: "utf8" }).trim();
    return (...args) => execFileSync(bun, [cli, "arc", ...args], {
        env: {
            ...process.env,
            HOME: trial.userHome,
            VERA_HOME: trial.home,
            VERA_DEV_INSTANCE: devInstance,
            VERA_DESKTOP_DEV_CLI: cli,
            VERA_DESKTOP_BUN: bun,
        },
        encoding: "utf8",
    }).trim();
}

// The assessment and the Home ids use the short form (place-number), not the full id.
function idOf(created) {
    const id = created.task?.shortId ?? created.shortId;
    assert.ok(id, `short id missing from ${JSON.stringify(created)}`);
    return id;
}

// Four tasks chained by their text (priorities 1, 2, 3, 1) and 36 more: 9 each at P1, P2 and P3, and 9 with no priority.
// With the chain, that is 11 at P1, 10 at P2 and 9 without a priority. The ids of those 9 come back as noPriority.
// Then two recorded chains, the larger one first.
export function seedTasks(arc) {
    const chain = [];
    const noPriority = [];
    ["Chain root", "Chain middle", "Chain upper", "Chain top"].forEach((title, index) => {
        const body = index === 0 ? "Base work." : `depends on ${chain[index - 1]}`;
        chain.push(idOf(JSON.parse(arc("task", "new", title, "--priority", String((index % 3) + 1), "--body", body, "--json"))));
    });
    const longBody = Array.from({ length: 400 }, (_, n) => `Paragraph ${n} describes the work in plain words.`).join(" ");
    for (let n = chain.length; n < SEED_COUNT; n += 1) {
        const title = n === 4 ? `Long title ${"word ".repeat(24).trim()}` : `Seed task ${n}`;
        const priority = n % 4 === 3 ? null : (n % 4) + 1;
        const args = ["task", "new", title, "--body", n === 5 ? longBody : `Body ${n}.`, "--json"];
        if (priority !== null) args.push("--priority", String(priority));
        const created = idOf(JSON.parse(arc(...args)));
        if (priority === null) noPriority.push(created);
    }
    const recorded = seedRecordedChain(arc, ["Release root", "Release middle", "Release upper", "Release top"]);
    seedRecordedChain(arc, ["Second root", "Second middle", "Second top"]);
    return { chain, recorded, noPriority };
}

// Tasks linked with Arc's own dependencies. Text such as "depends on mbp-1" gives only a possible link.
// They are all P4, which keeps them out of the P1, P2 and unrated counts.
function seedRecordedChain(arc, titles) {
    const ids = [];
    for (const title of titles) {
        const id = idOf(JSON.parse(arc("task", "new", title, "--priority", "4", "--body", "Linked work.", "--json")));
        if (ids.length > 0) arc("task", "dependency", "add", id, ids[ids.length - 1]);
        ids.push(id);
    }
    return ids;
}

// Sizes the window so the Arc frame is `target` wide, since the page layout depends on the frame's width.
// Where the window cannot get that narrow, the frame's own width is set instead.
export async function fitCenter(page, app, target) {
    const frame = page.locator(".arc-frame:visible");
    await frame.evaluate((el) => { el.style.width = ""; });
    const chrome = await page.evaluate(() => {
        const shown = [...document.querySelectorAll(".arc-frame")].find((el) => el.getClientRects().length > 0);
        return window.innerWidth - shown.clientWidth;
    });
    await resize(app, { width: target + chrome });
    let width = await frame.evaluate((el) => el.clientWidth);
    if (Math.abs(width - target) <= 2) return { width, fallback: false };
    await frame.evaluate((el, px) => { el.style.width = `${px}px`; }, target);
    await settle();
    width = await frame.evaluate((el) => el.clientWidth);
    assert.ok(Math.abs(width - target) <= 2, `the frame is ${width} px, not ${target} px`);
    return { width, fallback: true };
}

export async function resize(app, size) {
    await app.evaluate(({ BrowserWindow }, next) => {
        const win = BrowserWindow.getAllWindows()[0];
        const [width, height] = win.getContentSize();
        win.setContentSize(next.width ?? width, next.height ?? height);
    }, size);
    await settle();
}

export async function contentSize(app) {
    return app.evaluate(({ BrowserWindow }) => {
        const [width, height] = BrowserWindow.getAllWindows()[0].getContentSize();
        return { width, height };
    });
}

// Lists what spills past the page: a box that scrolls sideways, or an element whose right edge passes the page's.
export function overflowProblems(page) {
    return page.evaluate(() => {
        const problems = [];
        const shown = (selector) => [...document.querySelectorAll(selector)].find((el) => el.getClientRects().length > 0);
        for (const selector of [".arc-page-scroll", ".arc-home-page"]) {
            const box = shown(selector);
            if (box && box.scrollWidth > box.clientWidth + 1) problems.push(`${selector} scrolls sideways`);
        }
        const page = shown(".arc-home-page");
        const edge = page.getBoundingClientRect().right;
        for (const el of page.querySelectorAll("*")) {
            const rect = el.getBoundingClientRect();
            if (rect.width > 0 && rect.right > edge + 1) {
                const name = String(el.className.baseVal ?? el.className);
                problems.push(`${el.tagName.toLowerCase()}.${name} ends at ${Math.round(rect.right)} px, past ${Math.round(edge)} px`);
            }
        }
        return problems.slice(0, 5);
    });
}

// Heap after a forced collection, and the renderer working set, both in MB.
export async function sampleMemory(app, cdp) {
    await cdp.send("HeapProfiler.collectGarbage");
    // performance.memory is rounded and refreshed rarely, so it cannot show growth.
    const heapMb = (await cdp.send("Runtime.getHeapUsage")).usedSize / 1048576;
    const rssMb = await app.evaluate(({ app: electron }) => electron.getAppMetrics()
        .filter((item) => item.type === "Tab")
        .reduce((sum, item) => sum + item.memory.workingSetSize, 0) / 1024);
    const { nodes, jsEventListeners: listeners } = await cdp.send("Memory.getDOMCounters");
    return { heapMb, rssMb, nodes, listeners };
}

// Growth from the third reading to the last, in percent of the third.
export function growthPercent(series) {
    const from = series[2].heapMb;
    return (series[series.length - 1].heapMb - from) / from * 100;
}

export function printMemory(memory, trips) {
    const fmt = (item) => (item ? `${item.heapMb.toFixed(2)}/${item.rssMb.toFixed(1)}/${item.nodes}/${item.listeners}` : "-");
    console.log("Memory: heap MB/renderer working set MB/DOM nodes/listeners");
    memory.start.forEach((item, i) => console.log(`  start ${i + 1}: ${fmt(item)}`));
    for (let trip = 0; trip < trips; trip += 1) {
        console.log(`  trip ${trip + 1}: home ${fmt(memory.home[trip])}, tasks ${fmt(memory.tasks[trip])}, todos ${fmt(memory.todos[trip])}`);
    }
}

export const aliveProcesses = (pids) => pids.filter((pid) => {
    try { process.kill(pid, 0); return true; } catch { return false; }
});

// Writes a note through the Notes page's own API, then leaves the page to the caller.
export async function createNote(page, title, text) {
    await page.locator('[data-extension-page="/x/vera.notes/notes"]').click({ timeout: 45_000 });
    const element = await page.locator('iframe.browser-frame[title="Notes"]:visible').first().elementHandle({ timeout: 45_000 });
    const frame = await element.contentFrame();
    await frame.getByRole("button", { name: "New", exact: true }).waitFor({ timeout: 45_000 });
    await frame.evaluate(async (note) => {
        const discover = () => performance.getEntriesByType("resource").find((entry) => /\/discover$/.test(entry.name));
        while (discover() === undefined) await new Promise((resolve) => setTimeout(resolve, 100));
        const response = await fetch(discover().name.replace(/discover$/, "create"), {
            method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(note),
        });
        if (!response.ok) throw new Error(`Notes create: ${response.status}`);
    }, { title, text });
}
