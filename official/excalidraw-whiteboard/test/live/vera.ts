import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import type { Browser, Page } from "playwright-core";
import { focusCanvas, launchBrowser, LIVE_DIR, dragOnCanvas, row, screenPoints, waitUntil } from "./harness";

const CHECKOUT = process.env.VERA_CHECKOUT ?? join(import.meta.dir, "../../../..");
const HOME = mkdtempSync("/tmp/wb-vera-");
const DEV_LABEL = "whiteboard dev";
const RECORD_MODEL = "deepseek/deepseek-v4.1-flash-1214";
const MAX_TURNS = 10;
const EXT_DIR = join(import.meta.dir, "../../extension");
const PAGE_PATH = "/x/excalidraw-whiteboard/whiteboard";
const STAMP = new Date().toISOString().replace(/[:.]/g, "-");
const SHOT_DIR = join(LIVE_DIR, `vera-${STAMP}`);
const STEP_WAIT_MS = 150_000;

type Row = { status: "✅" | "⚠️" | "❌"; name: string; value: string };
type Handle = { page: Page; errors: string[]; hosts: Set<string> };
type Shape = { id: string; type: string; x: number; y: number; width: number; height: number; text: string };

function devInstancePath(home: string): string {
    const key = createHash("sha256").update(home).digest("hex").slice(0, 16);
    return join(homedir(), ".vera-dev/instances", `${key}.json`);
}

const rows: Row[] = [];
const handles: Handle[] = [];
const notes: string[] = [];
let turns = 0;
let hostPid = 0;
let session = "";
const sessions: string[] = [];
const storePath = join(HOME, "extension-data/excalidraw-whiteboard/whiteboards.sqlite");
const hostLog = join(HOME, "host.out.log");
// Vera records every trial home in one small file here, so that a later sweep can find it.
const pointerPath = devInstancePath(HOME);
const markerPath = join(HOME, "started");

function hostEnv(): Record<string, string> {
    const env = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<string, string>;
    return { ...env, VERA_HOME: HOME, VERA_DEV_INSTANCE: DEV_LABEL, VERA_EXTENSIONS: EXT_DIR };
}

function pageServerUrl(): string {
    const port = JSON.parse(readFileSync(join(HOME, "runtime/page-server.json"), "utf8")).port as number;
    return `http://127.0.0.1:${port}${PAGE_PATH}`;
}

async function cli(args: string[]): Promise<string> {
    const proc = Bun.spawn([process.execPath, "clients/cli/main.ts", ...args], { cwd: CHECKOUT, env: hostEnv(), stdout: "pipe", stderr: "pipe" });
    const out = await new Response(proc.stdout).text();
    const err = await new Response(proc.stderr).text();
    await proc.exited;
    return (out + err).trim();
}

// Each model case has its own session, so one case's history cannot affect the next.
async function newSession(): Promise<void> {
    const workspace = join(HOME, "workspace");
    mkdirSync(workspace, { recursive: true });
    const printed = await cli(["session", "start", "--workspace", workspace]);
    const id = printed.match(/^[a-z]+-[a-z]+-[0-9a-f]{16}$/m)?.[0];
    if (!id) throw new Error(`session did not start: ${printed}`);
    session = id;
    sessions.push(id);
}

function recordPath(id: string): string {
    return join(HOME, "runtime/sessions", `${id}.jsonl`);
}

function records(id: string): { type: string; timestamp: string; message?: { role: string; toolName?: string; errorMessage?: string; source?: { model: string } } }[] {
    return readFileSync(recordPath(id), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

function checkModel(): void {
    const models = new Set(records(session).flatMap((record) => record.message?.source?.model ?? []));
    if (models.size !== 1 || !models.has(RECORD_MODEL)) throw new Error(`unexpected model: ${[...models].join(", ")}`);
}

function turnErrors(): string {
    const errors = records(session).flatMap((record) => record.message?.errorMessage ?? []);
    return errors.length === 0 ? "none" : errors.map((error) => error.split(" (")[0]).join("; ");
}

function startHost(): number {
    const proc = Bun.spawn([process.execPath, "clients/host/main.ts"], {
        cwd: CHECKOUT,
        env: hostEnv(),
        stdout: Bun.file(hostLog),
        stderr: Bun.file(hostLog),
    });
    return proc.pid;
}

// The port file keeps the old port until a new page server writes it, so the wait polls the URL itself.
async function pageAnswers(): Promise<void> {
    await waitUntil(async () => {
        try {
            return (await fetch(pageServerUrl())).ok;
        } catch {
            return false;
        }
    }, 60000, "page server");
}

async function stopHost(pid: number): Promise<void> {
    process.kill(pid, "SIGTERM");
    await waitUntil(() => !alive(pid), 15000, `host ${pid} exit`);
}

function alive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

function store(): Database {
    return new Database(storePath, { readonly: true });
}

type Revision = { rev: number; author: string; created_at: number; changes: string };

function revisions(board: string): Revision[] {
    const db = store();
    const list = db.query<Revision, [string]>("SELECT rev, author, created_at, changes FROM revisions WHERE board_id = ? ORDER BY rev").all(board);
    db.close();
    return list;
}

function openConflicts(board: string): number {
    const db = store();
    const count = db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM conflicts WHERE board_id = ? AND resolved = 0").get(board)?.n ?? 0;
    db.close();
    return count;
}

function changesOf(rev: Revision): { id: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null }[] {
    return JSON.parse(rev.changes);
}

async function openPage(browser: Browser, url: string, waitForBoard: boolean): Promise<Handle> {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const handle: Handle = { page, errors: [], hosts: new Set() };
    page.on("pageerror", (error) => handle.errors.push(error.message));
    page.on("request", (request) => {
        const parsed = new URL(request.url());
        if (parsed.protocol === "http:" || parsed.protocol === "https:") handle.hosts.add(parsed.hostname);
        else handle.hosts.add(`${parsed.protocol}`);
    });
    await page.goto(url, { waitUntil: "load" });
    if (waitForBoard) {
        await page.waitForFunction(() => (window as unknown as { board?: unknown }).board !== undefined, undefined, { timeout: 20000 });
    }
    handles.push(handle);
    return handle;
}

async function boardElements(page: Page): Promise<Shape[]> {
    const all = await page.evaluate(() => (window as unknown as { board: { elements(): Record<string, unknown>[] } }).board.elements());
    return all.map((item) => ({ id: String(item.id), type: String(item.type), x: Number(item.x), y: Number(item.y), width: Number(item.width), height: Number(item.height), text: String(item.text ?? "") }));
}

function findShape(shapes: Shape[], predicate: (shape: Shape) => boolean): Shape | undefined {
    return shapes.find(predicate);
}

async function turn(text: string): Promise<void> {
    turns += 1;
    if (turns > MAX_TURNS) throw new Error(`turn cap ${MAX_TURNS} reached`);
    const sent = await cli(["session", "send", session, text]);
    notes.push(`send ${turns}: ${sent}`);
}

async function waitForIdle(): Promise<void> {
    const deadline = Date.now() + STEP_WAIT_MS;
    let idleReads = 0;
    while (Date.now() < deadline) {
        await Bun.sleep(1500);
        const status = await cli(["session", "status", session]);
        if (/waiting|approval|question/i.test(status)) {
            notes.push(`answer: ${await cli(["session", "answer", session, "approve"])}`);
            idleReads = 0;
        } else if (status.startsWith("idle")) {
            idleReads += 1;
            if (idleReads >= 2) return;
        } else {
            idleReads = 0;
        }
    }
    throw new Error("turn did not finish");
}

function toolResultTimes(): number[] {
    return records(session)
        .filter((record) => record.message?.role === "tool_result" && record.message.toolName === "whiteboard_edit")
        .map((record) => Date.parse(record.timestamp));
}

function nearest(times: number[], at: number): number | undefined {
    return times.reduce<number | undefined>((best, time) => (best === undefined || Math.abs(time - at) < Math.abs(best - at) ? time : best), undefined);
}

// A label is stored as the text element of a shape, so both the text and its container count.
function labelChange(change: { id: string; after: Record<string, unknown> | null }, label: string): boolean {
    return change.after?.text === label;
}

async function caseA(): Promise<void> {
    const url = pageServerUrl();
    const html = await fetch(url);
    const api = await fetch(url.replace(PAGE_PATH, `${PAGE_PATH}/api/boards`));
    const bundle = await fetch(url.replace(PAGE_PATH, `${PAGE_PATH}/api/bundle`));
    const ok = html.status === 200 && api.status === 200 && bundle.status === 200;
    rows.push({ status: ok ? "✅" : "❌", name: "a extension loads", value: `page ${html.status}, api ${api.status}, bundle ${bundle.status} ${bundle.headers.get("content-type")}` });
}

async function caseB(browser: Browser): Promise<{ board: string; page: Page; url: string }> {
    const list = await openPage(browser, pageServerUrl(), false);
    await list.page.getByRole("button", { name: "New drawing" }).click();
    await list.page.waitForURL(/board=/, { timeout: 20000 });
    await list.page.waitForFunction(() => (window as unknown as { board?: unknown }).board !== undefined, undefined, { timeout: 20000 });
    const url = list.page.url();
    const board = new URL(url).searchParams.get("board") ?? "";
    mkdirSync(SHOT_DIR, { recursive: true });
    await list.page.screenshot({ path: join(SHOT_DIR, "b-new-drawing.png") });
    rows.push({ status: list.errors.length === 0 && board !== "" ? "✅" : "❌", name: "b New drawing creates and opens a drawing", value: `board ${board}, page errors ${list.errors.length}` });
    return { board, page: list.page, url };
}

// The keyboard shortcut does not switch tools on this page, so the toolbar button is clicked by position.
async function pickRectangleTool(page: Page): Promise<void> {
    const box = await page.locator('[data-testid="toolbar-rectangle"]').boundingBox();
    if (!box) {
        throw new Error("rectangle toolbar button is not visible");
    }
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

async function caseC(page: Page, board: string): Promise<string> {
    await pickRectangleTool(page);
    // Scene points left of x 200 sit under the properties panel that opens for the rectangle tool.
    await dragOnCanvas(page, null, [[320, 140], [520, 240]]);
    await waitUntil(() => revisions(board).some((rev) => rev.author === "person"), 20000, "person revision saved");
    const before = await boardElements(page);
    const rect = findShape(before, (shape) => shape.type === "rectangle");
    await page.reload({ waitUntil: "load" });
    await page.waitForFunction(() => (window as unknown as { board?: unknown }).board !== undefined, undefined, { timeout: 20000 });
    const after = await boardElements(page);
    const sameRect = findShape(after, (shape) => shape.id === rect?.id);
    const authors = revisions(board).map((rev) => rev.author);
    const ok = rect !== undefined && sameRect !== undefined && sameRect.x === rect.x && sameRect.y === rect.y && authors.includes("person");
    rows.push({ status: ok ? "✅" : "❌", name: "c person draw persists after reload, author person", value: `rect ${rect?.id} at ${rect?.x},${rect?.y} after reload ${sameRect ? `${sameRect.x},${sameRect.y}` : "missing"}; authors ${[...new Set(authors)].join(",")}` });
    return rect?.id ?? "";
}

const LABELS = ["Model box", "Model ellipse"];

async function caseD(page: Page, board: string): Promise<Shape[]> {
    await page.evaluate(() => {
        (window as unknown as { __marker?: number }).__marker = 1;
    });
    const prompt = `On the whiteboard drawing ${board}, read it first, then add a box labelled "Model box" and an ellipse labelled "Model ellipse", with an arrow from the box to the ellipse. Use the whiteboard tools.`;
    const revBefore = revisions(board).length;
    await newSession();
    await turn(prompt);
    const seenAt = new Map<string, number>();
    const deadline = Date.now() + STEP_WAIT_MS;
    while (Date.now() < deadline && LABELS.some((label) => !seenAt.has(label))) {
        const shapes = await boardElements(page);
        const now = Date.now();
        for (const label of LABELS) {
            if (!seenAt.has(label) && findShape(shapes, (s) => s.text === label)) seenAt.set(label, now);
        }
        await Bun.sleep(25);
    }
    await waitForIdle();
    checkModel();
    const marker = await page.evaluate(() => (window as unknown as { __marker?: number }).__marker);
    const shapes = await boardElements(page);
    await page.screenshot({ path: join(SHOT_DIR, "d-model-shapes.png") });
    const agentRevs = revisions(board).slice(revBefore).filter((rev) => rev.author === "agent");
    const resultTimes = toolResultTimes();
    const timings = LABELS.map((label) => {
        const rev = agentRevs.find((r) => changesOf(r).some((c) => labelChange(c, label)));
        const seen = seenAt.get(label);
        const result = rev ? nearest(resultTimes, rev.created_at) : undefined;
        return {
            label,
            fromTool: seen !== undefined && result !== undefined ? seen - result : undefined,
            fromCommit: seen !== undefined && rev ? seen - rev.created_at : undefined,
        };
    });
    const ok = timings.every((t) => t.fromTool !== undefined) && marker === 1 && agentRevs.length > 0;
    const fmt = (value: number | undefined) => (value === undefined ? "n/a" : `${value} ms`);
    rows.push({
        status: ok ? "✅" : "❌",
        name: "d model turn adds shapes that appear live, no reload",
        value: timings.map((t) => `${t.label}: tool result to page ${fmt(t.fromTool)}, store commit to page ${fmt(t.fromCommit)}`).join("; ") + `; agent revisions ${agentRevs.length}; reload marker ${marker}; turn errors: ${turnErrors()}`,
    });
    return shapes;
}

async function caseF(page: Page, board: string, shapes: Shape[]): Promise<void> {
    const box = findShape(shapes, (s) => s.text === "Model box");
    if (!box) {
        rows.push({ status: "❌", name: "f person drags a model shape", value: "no model box to drag" });
        return;
    }
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await dragOnCanvas(page, "selection", [[cx, cy], [cx + 80, cy + 40]]);
    await waitUntil(() => revisions(board).some((rev) => rev.author === "person" && changesOf(rev).some((c) => c.id === box.id)), 20000, "person drag saved");
    const rev = revisions(board).filter((r) => r.author === "person" && changesOf(r).some((c) => c.id === box.id)).at(-1);
    const change = rev ? changesOf(rev).find((c) => c.id === box.id) : undefined;
    const dx = change && change.after ? Number(change.after.x) - box.x : NaN;
    rows.push({ status: Math.abs(dx - 80) <= 2 ? "✅" : "❌", name: "f person drags a model shape, author person", value: `moved ${dx.toFixed(1)} px in x, author ${rev?.author ?? "none"}` });
}

async function caseE(page: Page, board: string, rectId: string): Promise<void> {
    const prompt = `On the whiteboard drawing ${board}, read it first, then change the text of the element with id ${rectId} to "Model renamed". Use the whiteboard tools.`;
    const revBefore = revisions(board).length;
    await newSession();
    await turn(prompt);
    const start = (await boardElements(page)).find((s) => s.id === rectId);
    if (!start) throw new Error(`element ${rectId} not on page`);
    await focusCanvas(page);
    // The rectangle has no fill, so Excalidraw hits its stroke: the drag starts on the top edge.
    const [[px, py], [qx, qy]] = await screenPoints(page, [[start.x + 100, start.y], [start.x + 160, start.y + 30]]);
    const downAt = Date.now();
    await page.mouse.move(px, py);
    await page.mouse.down();
    await page.mouse.move(qx, qy, { steps: 8 });
    await waitUntil(() => revisions(board).slice(revBefore).some((rev) => rev.author === "agent" && changesOf(rev).some((c) => c.id === rectId || c.after?.containerId === rectId)), STEP_WAIT_MS, "model edit stored during drag");
    await page.mouse.up();
    const upAt = Date.now();
    await waitForIdle();
    checkModel();
    await page.screenshot({ path: join(SHOT_DIR, "e-concurrent.png") });
    const after = revisions(board).slice(revBefore);
    const agentRevs = after.filter((rev) => rev.author === "agent" && rev.created_at >= downAt && rev.created_at <= upAt);
    const overlap = agentRevs.length > 0;
    const agentRename = after.some((rev) => rev.author === "agent" && changesOf(rev).some((c) => (c.id === rectId || c.after?.containerId === rectId) && c.after?.text === "Model renamed"));
    const personMove = after.some((rev) => rev.author === "person" && changesOf(rev).some((c) => c.id === rectId));
    const end = (await boardElements(page)).find((s) => s.id === rectId);
    const movedBy = end ? end.x - start.x : undefined;
    const labelKept = (await boardElements(page)).some((s) => s.text === "Model renamed");
    const conflicts = openConflicts(board);
    const ok = overlap && agentRename && personMove && labelKept && conflicts === 0;
    rows.push({
        status: ok ? "✅" : "❌",
        name: "e person drag overlaps model rename, both kept, no conflict",
        value: `drag ${Math.round(downAt)} to ${Math.round(upAt)} ms, agent stored during drag ${overlap}; agent rename ${agentRename}, person move ${personMove} (x moved ${movedBy ?? "n/a"} px), label kept ${labelKept}; open conflicts ${conflicts}; turn errors: ${turnErrors()}`,
    });
}

async function caseG(board: string, page: Page, browser: Browser): Promise<void> {
    const before = await boardElements(page);
    await stopHost(hostPid);
    const stillRunning = await cli(["session", "status", session]).catch(() => "unknown");
    hostPid = startHost();
    await pageAnswers();
    const again = await openPage(browser, `${pageServerUrl()}?board=${board}`, true);
    const shapes = await boardElements(again.page);
    const key = (list: Shape[]) => list.map((s) => `${s.id}|${s.type}|${s.x}|${s.y}|${s.text}`).sort().join("\n");
    const same = key(before) === key(shapes);
    rows.push({ status: same && shapes.length === before.length ? "✅" : "❌", name: "g host restart keeps all shapes", value: `before ${before.length}, after ${shapes.length}, identical ${same}; session status during stop: ${stillRunning}` });
    await again.page.screenshot({ path: join(SHOT_DIR, "g-after-restart.png") });
}

function caseH(): void {
    const outside = [...new Set(handles.flatMap((h) => [...h.hosts]))];
    const others = outside.filter((host) => host !== "127.0.0.1");
    rows.push({ status: others.length === 0 ? "✅" : "❌", name: "h browser requests only to 127.0.0.1", value: `hosts seen ${outside.join(", ")}; others ${others.length}` });
}

async function caseI(): Promise<void> {
    const outside = (await Bun.$`find ${process.env.HOME}/.vera-dev ${process.env.HOME}/.local/share/vera ${process.env.HOME}/.config /tmp -maxdepth 2 -newer ${markerPath} -type f -not -path ${pointerPath} -not -path ${HOME + "*"} -not -path "/tmp/wb-*" -not -path "/tmp/vera-desktop*"`.nothrow().text()).trim();
    rows.push({ status: outside === "" ? "✅" : "⚠️", name: "i nothing written outside the home (bounded check)", value: outside === "" ? "no new files in the checked locations" : outside.split("\n").slice(0, 8).join(" | ") });
}

async function runCases(browser: Browser): Promise<void> {
    await caseA();
    const { board, page } = await caseB(browser);
    const rectId = await caseC(page, board);
    const shapes = await caseD(page, board);
    await caseF(page, board, shapes);
    await caseE(page, board, rectId);
    await caseG(board, page, browser);
    caseH();
    await caseI();
}

function keepEvidence(): void {
    copyFileSync(hostLog, join(SHOT_DIR, "host.out.log"));
    for (const id of sessions.filter((id) => existsSync(recordPath(id)))) copyFileSync(recordPath(id), join(SHOT_DIR, `${id}.jsonl`));
    const table = ["| | Case | Measured |", "|---|---|---|", ...rows.map((r) => `| ${r.status} | ${r.name} | ${r.value} |`)].join("\n");
    writeFileSync(join(SHOT_DIR, "table.md"), table);
    console.log(table);
    console.log(`turns used: ${turns}`);
    console.log(`screenshots: ${SHOT_DIR}`);
    for (const note of notes) console.log(`note: ${note}`);
}

async function main(): Promise<void> {
    mkdirSync(SHOT_DIR, { recursive: true });
    writeFileSync(markerPath, "");
    writeFileSync(join(HOME, "config.json"), JSON.stringify({ schema_version: 1, provider: "openrouter", model: RECORD_MODEL, reasoning_effort: "low" }));
    hostPid = startHost();
    const browser = await launchBrowser();
    try {
        await pageAnswers();
        await runCases(browser);
    } finally {
        await browser.close();
        await stopHost(hostPid);
        keepEvidence();
        rmSync(pointerPath, { force: true });
        rmSync(HOME, { recursive: true, force: true });
    }
}

await main();
