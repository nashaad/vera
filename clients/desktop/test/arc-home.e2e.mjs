// Arc Home in the desktop shell: assessment lifecycle, sections, tab folding, marks, panes and memory.
// Home shows the assessment only when homeAssessment is true: change its default in
// clients/ui/src/pages/arc/ArcShellPage.tsx and build before running this.
// Run with: node clients/desktop/test/arc-home.e2e.mjs
// HOME_SHOTS=<folder> saves screenshots, HOME_TRIPS=<count> lengthens the memory check.

import assert from "node:assert/strict";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import { openArcTab } from "./arc-nav.mjs";
import { configureFauxHome, until } from "./faux-home.mjs";
import {
    answerFor, contentSize, createNote, fitCenter, growthPercent, makeArc, overflowProblems, proposalsFor, resize,
    aliveProcesses, printMemory, sampleMemory, seedTasks, settle, SUMMARY, startProvider,
} from "./arc-home-support.mjs";
import { closeApp, COUNT_PROCESSES, startTrial } from "./trial.mjs";

const SHOTS = process.env.HOME_SHOTS ?? "";
const ASSESS = "Vera Arc Assessment";
const SECTIONS = ["warnings", "dependencies", "suggested", "priorities"];
const CHIPS = [{ priority: 1, count: 11 }, { priority: 2, count: 10 }];
const partLabel = (chip) => `${chip.count} open P${chip.priority} tasks`;
const ERROR_PREFIX = "faux-0/crow-0 could not answer:";
const WIDTHS = [320, 440, 612, 840];
// Tab tiers from ArcFrame.tsx: the More menu holds these tabs at each width (the switch is checked apart).
const TIERS = {
    320: { tier: "tiny", more: ["Todos", "Queue"] },
    440: { tier: "narrow", more: [] },
    612: { tier: "wide", more: [] },
    840: { tier: "wide", more: [] },
};
const SHORT_HEIGHT = 460;
const LATE_TASK = "Added after the report";
const CHAIN_WARNING = "The chain waits on its first task.";
const TRIPS = Number(process.env.HOME_TRIPS ?? 10);
// Percent. The engine keeps compiled code as it warms up, so the heap is never quite flat.
const MAX_HEAP_GROWTH = 5;
const NAMES = {
    1: "no assessment process at start or on opening Home",
    2: "Home before any assessment: P1 and P2 parts of the priority bar, the Triage count and one section",
    3: "assessment runs one process, shows Things to do cards and finishes clean",
    4: "cancel keeps the previous report",
    5: "a provider error is shown and the report is kept",
    6: "a task added from the CLI marks the report out of date",
    7: "each P1 and P2 part of the priority bar opens Tasks with matching rows; the Triage count matches unrated tasks",
    8: "a task id and a chain step in Things to do open the task as a Tasks row does",
    9: "section order and open sections persist across a restart",
    10: "at a short window the page scrolls to its last section, and the summary stays above the sections after each move",
    11: "tabs fold per width, no sideways overflow, aligned left edges and no outset buttons at 320, 440, 612 and 840 px",
    12: "repeated trips keep no DOM nodes, listeners or heap growth",
    13: "the right-pane switch: previews, unsaved text, closing, focus and restart",
    14: "Configure chooses a note without assessing, and the next assessment sends it",
    15: "marks and triage: snooze, set aside, P1 approval, Cancel writes nothing, restart, snooze dialog fit at 320 and 840 px, restore from the hidden line at the bottom of Home",
    16: "the switch: off opens tasks in the center; on opens them in the right pane and keeps Home, Tasks and Queue in the center",
    17: "an unsaved Tasks filter survives a visit to Home",
    18: "a saved layout with two Arc window tabs opens on the shown one without a tab strip, and the switch works there",
    19: "the Not rated part lists only unrated open tasks, and the Tasks priority filter reads No priority",
    20: "the largest chain comes first and open, and the second one expands to its steps",
    21: "a finished task turns its card into a tick row and the head reads 1 of N done",
};
const trial = startTrial();
const arc = makeArc(trial, `${basename(trial.root)} e2e`);
const provider = await startProvider();
const results = [];
const shots = [];
const launched = [];
const widths = [];
const memory = { start: [], home: [], tasks: [], todos: [] };
const timing = { assessSeconds: null };
let app;
let page;
let cdp;
let originalSize;

async function launchApp() {
    app = await trial.launch({ args: COUNT_PROCESSES });
    launched.push(app.process().pid);
    page = await app.firstWindow();
    await page.waitForSelector(".app[data-sessions]", { timeout: 45_000 });
    await trial.waitForHost();
    cdp = await page.context().newCDPSession(page);
}

async function relaunch() {
    await closeApp(app);
    await launchApp();
}

// A failed check can leave a sheet open, which would cover the page for the checks after it.
async function closeSheets() {
    for (let open = 0; open < 3 && await page.locator(".sheet-scrim").count() > 0; open += 1) {
        await page.keyboard.press("Escape");
        await settle();
    }
}

// One check. A failure is recorded and the run goes on, so later checks still report.
async function check(number, body) {
    try {
        await body();
        results.push({ number, status: "passed" });
        console.log(`check ${number} passed: ${NAMES[number]}`);
        return true;
    } catch (error) {
        const detail = String(error?.message ?? error).split("\n")[0];
        results.push({ number, status: "failed", detail });
        await shot(`failed-${number}`).catch(() => {});
        await closeSheets();
        console.error(`check ${number} FAILED: ${NAMES[number]}\n${error?.stack ?? error}`);
        return false;
    }
}

function utilityCount(table) {
    return app.evaluate((_, { name, service }) => globalThis[name]?.[service] ?? 0, { name: table, service: ASSESS });
}

async function shot(name) {
    if (!SHOTS) return;
    const path = join(SHOTS, `${name}.png`);
    await page.screenshot({ path });
    shots.push(path);
}

const squash = (text) => String(text ?? "").replace(/\s+/g, " ").trim();
const trailingCount = (text) => Number(squash(text).match(/(\d+)$/)[1]);

async function openTab(name) {
    await openArcTab(page, name);
    await settle(200);
}

async function openHome() {
    await openTab("Home");
    await page.locator(".arc-home-page:visible").waitFor({ timeout: 20_000 });
}

// Selectors inside the shown Home page. Kept Arc tabs stay mounted, so the visible one is the only one meant.
const HOME = ".arc-home-page:visible";
const homeLocator = (selector) => page.locator(`${HOME} ${selector}`);
const homeShown = () => page.locator(HOME).count();
const homeButton = (name) => page.locator(HOME).getByRole("button", { name, exact: true });
const warningId = (id) => `${HOME} [data-section="warnings"] :is(.arc-home-id, .arc-home-todo-step-id):text-is("${id}")`;
const cardText = () => page.locator(".arc-home-card").textContent();
const leadText = () => homeLocator(".arc-home-lead").textContent();
const alertText = async () => (await page.locator(".arc-home-card [role=alert]").allTextContents()).join(" | ");
const sectionOrder = () => homeLocator("[data-section]").evaluateAll((items) => items.map((item) => item.dataset.section));
const sectionStates = () => homeLocator("[data-section]").evaluateAll((items) => items.map((item) =>
    `${item.dataset.section}:${item.querySelector(".arc-home-toggle")?.getAttribute("aria-expanded")}`));
const activeProbe = () => page.evaluate(() => document.activeElement?.dataset.probe ?? "");
const pageScroller = () => page.locator(".arc-page-scroll:visible:has(> .arc-home-page)");

// Each click re-renders the list, so the closed toggles are read again every time.
async function openAllSections() {
    for (let i = 0; i < 5; i += 1) {
        const closed = homeLocator(".arc-home-toggle[aria-expanded=false]").first();
        if (await closed.count() === 0) break;
        await closed.click();
        await settle(200);
    }
}

async function checkNoProcessAtStart() {
    assert.equal(await utilityCount("utilityStarts"), 0, "a process started at app start");
    await openHome();
    assert.equal(await utilityCount("utilityStarts"), 0, "a process started on opening Home");
}

async function checkHomeBeforeAssessment() {
    await until("the Home report", async () => (await cardText()).includes("No assessment yet."));
    for (const chip of CHIPS) {
        const label = await homeLocator(`.arc-home-priority-part[data-priority="${chip.priority}"]`).getAttribute("aria-label");
        assert.equal(label, partLabel(chip), `priority bar part for P${chip.priority}`);
    }
    const footer = squash(await homeLocator(".arc-home-footer").textContent());
    const unrated = health().unrated.length;
    assert.ok(footer.includes(`Triage ${unrated} task`), `footer "${footer}" does not offer Triage ${unrated}`);
    assert.deepEqual(await sectionOrder(), ["priorities"], "only Priorities is listed");
    await shot("before-assessment");
}

async function checkAssessment(seed) {
    provider.state.answer = answerFor(seed);
    provider.hold();
    const pressedAt = Date.now();
    await homeButton("Assess").click();
    await homeLocator(".arc-home-assessing").waitFor({ timeout: 15_000 });
    assert.ok(await homeButton("Cancel").isVisible(), "Cancel is not shown while running");
    await until("one assessment process", async () => (await utilityCount("utilityStarts")) === 1);
    await shot("running");
    provider.release();
    await until("the finished report", async () => (await leadText()).includes(SUMMARY), 60_000);
    timing.assessSeconds = (Date.now() - pressedAt) / 1000;
    const cards = await homeLocator('[data-section="warnings"] .arc-home-todo-card').count();
    assert.ok(cards > 0, "Things to do shows no card after the assessment");
    assert.equal(squash(await homeLocator(".arc-home-age").textContent()), "Assessed just now", "age line");
    assert.deepEqual(await sectionOrder(), SECTIONS, "five sections in default order");
    await until("the assessment process to exit", async () => (await utilityCount("utilityLive")) === 0);
    const left = await app.evaluate(({ app: electron }, name) =>
        electron.getAppMetrics().filter((item) => item.name === name).length, ASSESS);
    assert.equal(left, 0, "an assessment process is still in app metrics");
    await shot("finished-default");
}

async function checkCancelKeepsReport() {
    provider.hold();
    await homeButton("Assess").click();
    await homeButton("Cancel").click();
    await until("the Assess button", () => homeButton("Assess").isVisible());
    assert.equal(await alertText(), "", "cancelling shows an error");
    assert.ok((await cardText()).includes("Assessment cancelled."), "the cancelled line");
    assert.ok((await leadText()).includes(SUMMARY), "the previous report is gone");
    assert.equal(await utilityCount("utilityStarts"), 2, "assessment processes in total");
    await until("no assessment process left", async () => (await utilityCount("utilityLive")) === 0);
    provider.release();
}

async function checkProviderError() {
    provider.state.mode = "error";
    await homeButton("Assess").click();
    await until("the error line", async () => (await alertText()).includes(ERROR_PREFIX), 60_000);
    console.log(`  error line: "${await alertText()}"`);
    provider.state.mode = "answer";
    assert.ok((await leadText()).includes(SUMMARY), "the report was lost after the error");
    await until("no assessment process left", async () => (await utilityCount("utilityLive")) === 0);
    await shot("error");
}

async function checkStale() {
    // Priority 3 moves neither P1 nor P2, so check 7 still sees 11 and 10.
    arc("task", "new", LATE_TASK, "--priority", "3", "--json");
    await until("the out-of-date line", async () =>
        squash(await homeLocator(".arc-home-age").textContent()) === "Assessment out of date", 30_000);
    await shot("stale");
}

// Earlier Tasks views stay mounted but hidden, so only shown elements belong to the current view.
const shownText = (selector) => page.evaluate((s) =>
    ([...document.querySelectorAll(s)].find((el) => el.getClientRects().length > 0)?.textContent ?? "").trim(), selector);
const shownTexts = (selector) => page.evaluate((s) =>
    [...document.querySelectorAll(s)].filter((el) => el.getClientRects().length > 0).map((el) => el.textContent), selector);
const shownCount = (selector) => page.evaluate((s) =>
    [...document.querySelectorAll(s)].filter((el) => el.getClientRects().length > 0).length, selector);

async function checkCounts() {
    for (const chip of CHIPS) {
        await openHome();
        const part = homeLocator(`.arc-home-priority-part[data-priority="${chip.priority}"]`);
        const label = await part.getAttribute("aria-label");
        await part.click();
        await until("the shown task rows", async () => (await shownCount("[data-arc-task]")) > 0, 15_000);
        await settle();
        const footer = await shownText(".arc-task-foot");
        const rows = await shownCount("[data-arc-task]");
        const priority = await shownText('[aria-label="Priority"]');
        console.log(`  Home "${label}": footer "${footer}", ${rows} rows, priority control "${priority}"`);
        assert.equal(label, partLabel(chip), "Home priority bar part");
        assert.equal(Number.parseInt(footer, 10), chip.count, `footer "${footer}" against Home "${label}"`);
        assert.equal(rows, chip.count, `${rows} rows against Home "${label}"`);
        assert.ok(priority.includes(`P${chip.priority}`), `priority control "${priority}" does not show P${chip.priority}`);
    }
    await openHome();
    const triage = squash(await homeLocator(".arc-home-footer").textContent());
    const unrated = health().unrated.length;
    assert.ok(triage.includes(`Triage ${unrated} task`), `footer "${triage}" against ${unrated} unrated tasks`);
}

// Opens a task from the element, leaves it again, and says where it opened and where focus landed.
// With a tab name, it also says whether that tab's list is still shown in the center.
async function openAndReturn(selector, title, tab) {
    const pressed = page.locator(selector).filter({ visible: true }).first();
    await pressed.evaluate((el) => { el.dataset.probe = "pressed"; });
    await pressed.click();
    await until(`the task "${title}"`, async () => (await shownTexts("main")).some((text) => text.includes(title)), 15_000);
    await settle();
    const opened = {
        sheet: await page.locator('[data-overlay="arc-record"]').count() > 0,
        place: await page.locator(RIGHT_PANE).filter({ visible: true, hasText: title }).count() > 0 ? "rightPane" : "center",
    };
    if (tab) opened.listInCenter = await shownCount(`[data-placement="center"] .arc-frame[data-tab="${tab}"]`) > 0;
    if (opened.place === "rightPane") await page.locator(RIGHT_PANE_CLOSE).click();
    else await page.getByRole("button", { name: "Back", exact: true }).first().click();
    await settle();
    const focus = await activeProbe();
    await page.evaluate(() => document.querySelectorAll("[data-probe]").forEach((el) => { delete el.dataset.probe; }));
    return { ...opened, focus };
}

// Home must open a task the way a row on Tasks does.
async function checkWarningsId({ chain, recorded }) {
    await openTab("Tasks");
    const fromTasks = await openAndReturn(`[data-arc-task]:has-text("${LATE_TASK}")`, LATE_TASK);
    await openHome();
    const fromHome = await openAndReturn(`${warningId(chain[0])}`, "Chain root");
    console.log(`  from Tasks ${JSON.stringify(fromTasks)}, from Home ${JSON.stringify(fromHome)}`);
    assert.deepEqual(fromHome, fromTasks, "a task opened from Home and from Tasks");
    const card = homeLocator('[data-section="warnings"] .arc-home-todo-card[data-kind="chain"]');
    assert.equal(squash(await card.locator(".arc-home-title").textContent()), "Release root", "the chain card's title");
    assert.equal(await card.locator(".arc-home-todo-step").count(), 3, "steps on the chain card");
    assert.equal(squash(await card.locator(".arc-home-todo-more").textContent()), "+1 more", "the rest of the chain");
    const fromStep = await openAndReturn(warningId(recorded[1]), "Release middle");
    assert.deepEqual(fromStep, fromTasks, "a task opened from a chain step and from Tasks");
    assert.ok((await leadText()).includes(SUMMARY), "Back did not return to Home");
}

// Four steps: a real drag, arrow keys on the grip, Reset order, then one more move and a restart.
async function checkOrderPersists() {
    await openHome();
    // The Things to do list is tall, so it is folded to bring Dependencies into the window for the drag.
    await homeLocator('[data-section="warnings"] .arc-home-toggle').click();
    await settle();
    const grip = await homeLocator('[data-grip="warnings"]').boundingBox();
    const row = await homeLocator('[data-section="dependencies"]').boundingBox();
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(grip.x + grip.width / 2, row.y + row.height * 0.8, { steps: 20 });
    await page.mouse.up();
    await settle();
    assert.deepEqual(await sectionOrder(), ["dependencies", "warnings", "suggested", "priorities"], "order after drag");

    await homeLocator('[data-grip="warnings"]').focus();
    await page.keyboard.press("ArrowDown");
    await settle();
    assert.deepEqual(await sectionOrder(), ["dependencies", "suggested", "warnings", "priorities"], "order after ArrowDown");
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.grip), "warnings", "focus left the grip");

    await homeButton("Reset order").click();
    await settle();
    assert.deepEqual(await sectionOrder(), SECTIONS, "order after Reset order");

    await homeLocator('[data-grip="priorities"]').focus();
    await page.keyboard.press("ArrowUp");
    await settle();
    assert.deepEqual(await sectionOrder(), ["warnings", "dependencies", "priorities", "suggested"], "order after the last move");

    const before = await sectionStates();
    await relaunch();
    await openHome();
    assert.deepEqual(await sectionStates(), before, "order and open sections after restart");
}

const RIGHT_PANE = '[data-placement="rightPane"]:not([hidden])';
const DRAFT_WARNING = '[data-overlay="arc-dirty-draft"]';
const RIGHT_PANE_CLOSE = '[data-content-area="rightPane"] .switcher-close';
const SWITCH_NAME = "Open tasks in right pane";
const inlineSwitch = () => page.locator('.arc-frame:visible button[role="switch"]');
const moreButton = () => page.locator(".arc-frame:visible .arc-frame-more");
const switchEntry = () => page.getByRole("menuitemcheckbox", { name: SWITCH_NAME }).filter({ visible: true });

// The switch sits in the row, or in More when the row is narrow. Returns its state and, for More, leaves the menu open.
async function readSwitch() {
    if (await inlineSwitch().count() > 0) return await inlineSwitch().getAttribute("aria-checked");
    await moreButton().click();
    return await switchEntry().getAttribute("aria-checked");
}

async function switchState() {
    const state = await readSwitch();
    if (await inlineSwitch().count() === 0) { await page.keyboard.press("Escape"); await settle(150); }
    return state;
}

async function setSwitch(wanted) {
    const state = await readSwitch();
    const inline = await inlineSwitch().count() > 0;
    if (state !== String(wanted)) await (inline ? inlineSwitch() : switchEntry()).click();
    else if (!inline) await page.keyboard.press("Escape");
    await settle();
    assert.equal(await switchState(), String(wanted), `switch ${wanted}`);
}

async function rightPaneShows(id) {
    const pane = page.locator(RIGHT_PANE);
    return await pane.count() > 0 && await pane.getByText(id, { exact: false }).count() > 0;
}

// A chain step names its task in its code element, so the id is read from there.
const focusedHomeId = () => page.evaluate(() => {
    const focused = document.activeElement;
    if (focused?.matches(".arc-home-id")) return focused.textContent;
    if (focused?.matches(".arc-home-todo-step")) return focused.querySelector(".arc-home-todo-step-id").textContent;
    return focused?.outerHTML.slice(0, 120);
});

// Another Home task asks before it replaces a preview with unsaved text, and Keep editing keeps both.
async function checkUnsavedPreviewIsKept([other, shown]) {
    const pane = page.locator(RIGHT_PANE);
    await pane.getByRole("button", { name: "Edit description" }).click();
    await pane.locator('[aria-label="Task body"]').click();
    await page.keyboard.type("Unsaved words");
    await homeLocator(`[data-section="warnings"] :is(.arc-home-id, .arc-home-todo-step-id):text-is("${other}")`).click();
    await page.locator(DRAFT_WARNING).getByRole("button", { name: "Keep editing" }).click();
    await page.locator(DRAFT_WARNING).waitFor({ state: "detached" });
    assert.ok(await rightPaneShows(shown), `the preview of ${shown} was replaced`);
    assert.match(await pane.locator('[aria-label="Task body"]').innerText(), /Unsaved words/, "the unsaved text is gone");
    assert.equal(await homeShown(), 1, "Home left the center");
}

// With the switch on, each Home task opens in the right pane and Home stays in the center.
async function checkRightPaneSwitch() {
    await openHome();
    const wasShown = await page.locator(RIGHT_PANE).count() > 0;
    await setSwitch(true);

    const ids = [...new Set(await homeLocator('[data-section="warnings"] :is(.arc-home-id, .arc-home-todo-step-id)').allTextContents())];
    assert.ok(ids.length >= 2, `need two warning tasks, found ${ids.length}`);
    for (const id of ids.slice(0, 2)) {
        await homeLocator(`[data-section="warnings"] :is(.arc-home-id, .arc-home-todo-step-id):text-is("${id}")`).click();
        await until(`task ${id} in the right pane`, () => rightPaneShows(id), 15_000);
        assert.equal(await homeShown(), 1, "Home left the center");
    }
    assert.equal(await page.locator(RIGHT_PANE_CLOSE).count(), 1, "one preview tab");

    await shot("right-pane");
    await checkUnsavedPreviewIsKept(ids);

    await page.locator(RIGHT_PANE_CLOSE).click();
    await page.locator(DRAFT_WARNING).getByRole("button", { name: "Discard changes" }).click();
    await until("the right pane as it was before", async () => await page.locator(RIGHT_PANE).count() > 0 === wasShown);
    await settle();
    assert.equal(await focusedHomeId(), ids[1], "focus after closing the preview");

    await relaunch();
    await openHome();
    assert.equal(await switchState(), "true", "switch after restart");
    await setSwitch(false);
}

async function openConfigure() {
    await homeLocator(".arc-home-configure").click();
    const sheet = page.locator('[data-overlay="arc-configure"]');
    await sheet.waitFor({ timeout: 10_000 });
    return sheet;
}

const configureRow = (sheet, title) => sheet.locator("li.arc-home-configure-item").filter({ hasText: title });

async function checkConfigure() {
    const fact = "The lighthouse rota is settled every second Thursday.";
    await setPanes({ sidebar: true, pane: false });
    await createNote(page, "Lighthouse rota", `${fact}\n\n${"The rota names one keeper for each night. ".repeat(40)}`);
    // Opening Notes folds the sidebar away, so it is shown again before the page is used.
    await setPanes({ sidebar: true, pane: false });
    await openHome();
    const starts = await utilityCount("utilityStarts");

    const sheet = await openConfigure();
    assert.equal(await homeLocator(".arc-home-configure").getAttribute("aria-label"), "Configure, no notes chosen", "no notes at start");
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "detached", timeout: 10_000 });
    assert.ok(await page.evaluate(() => document.activeElement?.classList.contains("arc-home-configure") ?? false), "focus back on Configure");

    await openConfigure();
    await sheet.locator('input[type="search"]').fill("lighthouse");
    const row = configureRow(sheet, "Lighthouse rota");
    await row.waitFor({ timeout: 15_000 });
    assert.ok(squash(await row.locator(".arc-home-configure-summary").textContent()).includes("The lighthouse rota is settled"), "the first words are not shown");
    await row.locator("label.arc-home-check").click();
    assert.match(squash(await sheet.locator(".arc-home-configure-count").textContent()), /^1 of \d+ chosen$/, "the count of chosen notes");
    await row.getByRole("button", { name: "Preview Lighthouse rota", exact: true }).click();
    await sheet.locator(".arc-home-note-preview").getByText(fact).waitFor({ timeout: 15_000 });
    await shot("configure");
    await checkSheetWidths(sheet);
    await sheet.getByRole("button", { name: "Save selection", exact: true }).click();
    await sheet.waitFor({ state: "detached", timeout: 10_000 });
    assert.equal(await homeLocator(".arc-home-configure").getAttribute("aria-label"), "Configure, 1 note chosen", "Configure after saving");
    assert.equal(await utilityCount("utilityStarts"), starts, "an assessment process started");

    provider.state.lastRequest = "";
    await homeButton("Assess").click();
    await until("the note's text in the request", async () => provider.state.lastRequest.includes(fact));
    await homeButton("Assess").waitFor({ timeout: 30_000 });
    assert.equal(await alertText(), "", "the assessment with a note failed");
}

async function checkSheetWidths(sheet) {
    for (const width of [480, 840]) {
        await resize(app, { width });
        await settle();
        const sideways = await sheet.evaluate((node) => [node, ...node.querySelectorAll("*")]
            .filter((el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== "visible").length);
        assert.equal(sideways, 0, `${sideways} parts of the sheet scroll sideways at ${width} px`);
        await shot(`configure-${width}`);
    }
    await resize(app, originalSize);
    await settle();
}

async function shotInTheme(name) {
    await page.locator('button[data-page="settings"]').click();
    await page.locator(`[data-theme-card="${name}"]`).click();
    await openHome();
}

const cardHidden = () => page.locator(".arc-home-card").evaluate((el) => el.scrollHeight - el.clientHeight);

async function summaryAboveSections() {
    const card = await page.locator(".arc-home-card").boundingBox();
    const tops = await homeLocator("[data-section]").evaluateAll((items) => items.map((item) => item.getBoundingClientRect().top));
    assert.ok(tops.every((top) => card.y + card.height <= top + 1), `the summary (bottom ${Math.round(card.y + card.height)}) overlaps a section`);
}

// The page scrolls as one, so the summary may leave the view at the bottom, but it must never be cut off or sit below a section.
async function checkSummaryFixed() {
    await openHome();
    await openAllSections();
    await resize(app, { height: SHORT_HEIGHT });
    const scroller = pageScroller();
    const overflow = await scroller.evaluate((el) => el.scrollHeight - el.clientHeight);
    assert.ok(overflow > 0, `the page does not overflow at this height (${overflow} px)`);
    const cut = await cardHidden();
    assert.equal(cut, 0, `${cut} px of the summary are cut off`);

    await scroller.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await settle();
    assert.ok(await scroller.evaluate((el) => el.scrollTop) > 0, "the page did not scroll");
    const last = (await sectionOrder()).at(-1);
    const lastBox = await homeLocator(`[data-section="${last}"]`).boundingBox();
    const windowHeight = await page.evaluate(() => window.innerHeight);
    assert.ok(lastBox.y + lastBox.height <= windowHeight + 1, `the last section ends at ${Math.round(lastBox.y + lastBox.height)} px, past the window`);

    await scroller.evaluate((el) => { el.scrollTop = 0; });
    await settle();
    await summaryAboveSections();
    for (const key of SECTIONS) {
        await homeLocator(`[data-grip="${key}"]`).focus();
        await page.keyboard.press("ArrowDown");
        await settle();
        await summaryAboveSections();
    }
    await shot("finished-all-open");
    if (await homeButton("Reset order").count() > 0) await homeButton("Reset order").click();
    await settle();
    const original = await page.evaluate(() => document.documentElement.getAttribute("data-theme"));
    await shotInTheme("light");
    await shot("finished-all-open-light");
    await shotInTheme(original);
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute("data-theme")), original, "theme not restored");
}

async function setPanes({ sidebar, pane }) {
    for (const [name, wanted] of [["sidebar", sidebar], ["rightPane", pane]]) {
        if ((await page.locator(`[data-location="${name}"]`).isVisible()) !== wanted) {
            await page.locator(`[data-header-toggle="${name}"]`).first().click();
        }
        await settle();
    }
}

// The More menu's entries, read while it is open. Empty when the frame has no More menu.
async function moreMenuTabs() {
    const more = page.locator(".arc-frame:visible .arc-frame-more");
    if (await more.count() === 0) return [];
    await more.click();
    const items = (await page.getByRole("menuitemcheckbox").filter({ visible: true }).allTextContents()).map(squash);
    await page.keyboard.press("Escape");
    await settle(150);
    return items;
}

async function tabProblems(label, width) {
    const problems = [];
    const expected = TIERS[width];
    const tier = await page.locator(".arc-frame:visible").getAttribute("data-tier");
    if (tier !== expected.tier) problems.push(`${label}: tier "${tier}", expected "${expected.tier}"`);
    const more = (await moreMenuTabs()).filter((name) => name !== SWITCH_NAME);
    if (JSON.stringify([...more].sort()) !== JSON.stringify([...expected.more].sort())) {
        problems.push(`${label}: More holds [${more.join(", ")}], expected [${expected.more.join(", ")}]`);
    }
    const tab = await page.locator(".arc-frame:visible .arc-frame-tabs button:visible").first().boundingBox();
    const title = await homeLocator(".arc-home-health-title").boundingBox();
    if (Math.abs(tab.x - title.x) > 1) problems.push(`${label}: first tab at ${tab.x} px, Health title at ${title.x} px`);
    return problems;
}

// Nothing in a Things to do card may pass the card's right edge.
async function cardProblems() {
    return homeLocator(".arc-home-todo-card").evaluateAll((cards) => cards.flatMap((card) => {
        const edge = card.getBoundingClientRect().right;
        return [...card.querySelectorAll("*")]
            .filter((el) => el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().right > edge + 1)
            .map((el) => `card part ${String(el.className.baseVal ?? el.className)} ends past its card`);
    }).slice(0, 3));
}

// Cards sit two to a row once the frame is wide enough, and one to a row below that.
async function columnProblems(width) {
    const lefts = await homeLocator(".arc-home-todo-card").evaluateAll((cards) => cards.map((card) => Math.round(card.getBoundingClientRect().left)));
    const columns = new Set(lefts).size;
    const expected = width >= 612 ? 2 : 1;
    return columns === expected ? [] : [`cards in ${columns} columns, expected ${expected}`];
}

async function outsetButtons() {
    return homeLocator("button").evaluateAll((items) => items.filter((item) => getComputedStyle(item).borderStyle === "outset").length);
}

async function measure(width, pane, problems) {
    const fit = await fitCenter(page, app, width);
    const label = `${width} px, pane ${pane}`;
    problems.push(...(await overflowProblems(page)).map((problem) => `${label}: ${problem}`));
    const cut = await cardHidden();
    if (cut > 0) problems.push(`${label}: ${cut} px of the summary are cut off`);
    const outset = await outsetButtons();
    if (outset > 0) problems.push(`${label}: ${outset} buttons have an outset border`);
    if (pane === "closed") problems.push(...(await tabProblems(label, width)));
    problems.push(...(await cardProblems()).map((problem) => `${label}: ${problem}`));
    problems.push(...(await columnProblems(width)).map((problem) => `${label}: ${problem}`));
    widths.push({ width, pane, centre: fit.width, fallback: fit.fallback });
    await shot(`width-${width}-${pane}`);
}

async function checkWidths() {
    await openHome();
    await openAllSections();
    const problems = [];
    try {
        await setPanes({ sidebar: false, pane: false });
        for (const width of WIDTHS) await measure(width, "closed", problems);
        // A task preview is what opens the right pane beside Arc.
        await setSwitch(true);
        await homeLocator('[data-section="warnings"] :is(.arc-home-id, .arc-home-todo-step-id)').first().click();
        await page.locator(RIGHT_PANE).waitFor({ timeout: 15_000 });
        for (const width of [612, 840]) await measure(width, "open", problems);
        await page.locator(RIGHT_PANE_CLOSE).click();
        await settle();
        await setSwitch(false);
    } finally {
        await setPanes({ sidebar: true, pane: false });
        await resize(app, originalSize);
    }
    assert.equal(problems.length, 0, problems.join("; "));
}

async function checkMemory() {
    await relaunch();
    for (let i = 0; i < 3; i += 1) memory.start.push(await sampleMemory(app, cdp));
    await openHome();
    await openAllSections();
    for (let trip = 0; trip < TRIPS; trip += 1) {
        await openTab("Tasks");
        await openHome();
        memory.home.push(await sampleMemory(app, cdp));
    }
    for (let trip = 0; trip < TRIPS; trip += 1) {
        await openTab("Tasks");
        memory.tasks.push(await sampleMemory(app, cdp));
        await openTab("Todos");
        memory.todos.push(await sampleMemory(app, cdp));
    }
    printMemory(memory, TRIPS);
    for (const [name, series] of Object.entries({ Home: memory.home, Tasks: memory.tasks, Todos: memory.todos })) {
        const first = series[2];
        const last = series[TRIPS - 1];
        console.log(`Heap growth, trip 3 to trip ${TRIPS}: ${name} ${growthPercent(series).toFixed(1)}%`);
        assert.ok(last.nodes <= first.nodes, `${name} keeps DOM nodes: ${first.nodes} to ${last.nodes}`);
        assert.ok(last.listeners <= first.listeners, `${name} keeps event listeners: ${first.listeners} to ${last.listeners}`);
        assert.ok(growthPercent(series) <= MAX_HEAP_GROWTH, `${name} heap grew ${growthPercent(series).toFixed(1)}%`);
    }
}

// Home's marks and ratings write the store. Each write is read back through the CLI after a restart.
const idsOf = (rows) => rows.map((row) => row.taskId).sort();
const sameIds = (actual, expected, message) => assert.deepEqual([...actual].sort(), [...expected].sort(), message);
const health = () => JSON.parse(arc("health", "report", "--json"));
const warningMarks = () => health().marks.filter((mark) => mark.kind === "warning").length;
const priorityOf = (id) => {
    const shown = JSON.parse(arc("task", "show", id, "--json"));
    return (shown.task ?? shown).priority;
};
const taskListIds = () => JSON.parse(arc("task", "list", "--json")).items.map((task) => task.shortId ?? task.id);

async function snoozeCard(reason) {
    await homeLocator('[data-section="warnings"] .arc-home-todo-card').filter({ hasText: reason }).getByRole("button", { name: /^Later:/ }).click();
    const sheet = page.locator('[data-overlay="arc-snooze"]');
    await sheet.waitFor({ timeout: 10_000 });
    await sheet.getByLabel("Return").selectOption("restore");
    await sheet.getByRole("button", { name: "Hide", exact: true }).click();
    await sheet.waitFor({ state: "detached", timeout: 10_000 });
}

async function setAsideSuggestion(title) {
    await homeLocator("[data-suggestion]").filter({ hasText: title }).getByRole("button", { name: "Not now", exact: true }).click();
    const sheet = page.locator('[data-overlay="arc-snooze"]');
    await sheet.waitFor({ timeout: 10_000 });
    await sheet.getByRole("button", { name: "Hide", exact: true }).click();
    await sheet.waitFor({ state: "detached", timeout: 10_000 });
}

async function openTriage() {
    await homeLocator(".arc-home-footer .arc-home-link").filter({ hasText: /^Triage/ }).click();
    const sheet = page.locator('[data-overlay="arc-triage"]');
    await sheet.waitFor({ timeout: 10_000 });
    return sheet;
}

const triageRow = (sheet, id) => sheet.locator("li").filter({ has: page.locator(`select[aria-label="Priority for ${id}"]`) });

// Checking the proposed P3 to P5 ratings and applying them needs no approval step.
async function applyRoutine(routine) {
    const sheet = await openTriage();
    await sheet.getByRole("button", { name: "Apply selected", exact: true }).click();
    await sheet.waitFor({ state: "detached", timeout: 15_000 });
    await until("the P3 to P5 ratings written", async () => routine.every((item) => priorityOf(item.taskId) === item.priority), 20_000);
}

// Cancel in the approval step returns to the sheet and writes nothing. Approve P1 then writes it.
async function approveUrgent(target, unratedBefore) {
    const sheet = await openTriage();
    await triageRow(sheet, target).locator("label.arc-home-check").click();
    await sheet.getByRole("button", { name: "Apply selected", exact: true }).click();
    await page.getByText("Approve high priority?", { exact: true }).waitFor({ timeout: 10_000 });
    const box = await sheet.boundingBox();
    assert(box.width > 380 && box.height < 300, `the approval dialog is a small box, not a strip: ${JSON.stringify(box)}`);
    await shot("approve-dialog");
    await sheet.getByRole("button", { name: "Cancel", exact: true }).click();
    await settle();
    sameIds(idsOf(health().unrated), unratedBefore, "Cancel in the approval step wrote nothing");
    await sheet.getByRole("button", { name: "Apply selected", exact: true }).click();
    await sheet.getByRole("button", { name: "Approve P1", exact: true }).click();
    await until("the approved proposal to leave the unrated list", async () => !idsOf(health().unrated).includes(target), 20_000);
}

async function setAsideAndSnooze(chain, marksBefore) {
    await snoozeCard(CHAIN_WARNING);
    await until("the snoozed warning", async () => warningMarks() === marksBefore + 1, 15_000);
    await setAsideSuggestion("Finish the base task");
    await until("the set-aside task", async () => health().later.some((item) => item.taskId === chain[0]), 15_000);
}

async function checkMarks(seed) {
    const { chain } = seed;
    const { urgent, routine } = proposalsFor(seed);
    await openHome();
    await openAllSections();
    const queueBefore = arc("queue", "list");
    const marksBefore = warningMarks();
    const unratedBefore = idsOf(health().unrated);
    for (const { taskId } of [...urgent, ...routine]) assert.ok(unratedBefore.includes(taskId), `${taskId} has a proposal but is not listed as unrated`);

    const cancelled = await openTriage();
    await cancelled.getByRole("button", { name: "Cancel", exact: true }).click();
    await cancelled.waitFor({ state: "detached", timeout: 10_000 });
    sameIds(idsOf(health().unrated), unratedBefore, "Cancel on Triage wrote nothing");

    await setAsideAndSnooze(chain, marksBefore);
    await applyRoutine(routine);
    await openHome();
    await openAllSections();
    await approveUrgent(urgent[0].taskId, idsOf(health().unrated));

    await relaunch();
    await openHome();
    await openAllSections();
    const rated = new Map([urgent[0], ...routine].map((item) => [item.taskId, item.priority]));
    const stillUnrated = unratedBefore.filter((id) => !rated.has(id));
    sameIds(idsOf(health().unrated), stillUnrated, "the proposals not rated stay unrated after a restart");
    for (const [id, priority] of rated) assert.equal(priorityOf(id), priority, `${id} priority after the write`);
    for (const id of stillUnrated) assert.ok(!priorityOf(id), `${id} gained a priority it was never given`);
    assert.ok(health().later.some((item) => item.taskId === chain[0]), "the set-aside task is not set aside after a restart");
    assert.ok(taskListIds().includes(chain[0]), "the set-aside task is missing from the task list");
    assert.equal(warningMarks(), marksBefore + 1, "the snooze did not hold after a restart");
    assert.equal(arc("queue", "list"), queueBefore, "the queue changed");

    await checkSnoozeDialogWidths();
    await restoreHidden();
    assert.equal(warningMarks(), marksBefore, "the restored warning is still snoozed");
    assert.ok(!health().later.some((item) => item.taskId === chain[0]), "the restored task is still set aside");
}

// The snooze dialog must sit inside the window at 320 and 840 px, and nothing may spill past the page.
async function checkSnoozeDialogWidths() {
    const problems = [];
    try {
        for (const width of [320, 840]) {
            await fitCenter(page, app, width);
            problems.push(...(await overflowProblems(page)).map((problem) => `${width} px: ${problem}`));
            const trouble = await snoozeDialogTrouble();
            if (trouble) problems.push(`${width} px: ${trouble}`);
            await shot(`snooze-${width}`);
        }
    } finally {
        await resize(app, originalSize);
    }
    assert.equal(problems.length, 0, problems.join("; "));
}

async function snoozeDialogTrouble() {
    await homeLocator('[data-row-list="warnings"] button[aria-label^="Later:"]').first().click();
    const sheet = page.locator('[data-overlay="arc-snooze"]');
    await sheet.waitFor({ timeout: 10_000 });
    const box = await sheet.boundingBox();
    const view = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
    await sheet.getByRole("button", { name: "Cancel", exact: true }).click();
    await sheet.waitFor({ state: "detached", timeout: 10_000 });
    const inside = box.x >= 0 && box.x + box.width <= view.width + 1 && box.y >= 0 && box.y + box.height <= view.height + 1;
    return inside ? null : `snooze dialog at ${Math.round(box.x)},${Math.round(box.y)} size ${Math.round(box.width)}x${Math.round(box.height)} in a ${view.width}x${view.height} window`;
}

// The snoozed card and the set-aside task share a title, so the card is found by its reason and restored first.
async function restoreHidden() {
    await openHome();
    const toggle = page.locator(".arc-home-hidden-toggle");
    await until("the hidden line reads 2 hidden", async () => (await toggle.textContent()).includes("2 hidden"), 15_000);
    assert.equal(await toggle.getAttribute("aria-expanded"), "false", "the hidden line is open before it is clicked");
    await toggle.click();
    const rows = page.locator(".arc-home-hidden .arc-home-hidden-row");
    assert.equal(await rows.count(), 2, "rows in the hidden list");
    await shot("hidden");
    for (const row of [rows.filter({ hasText: CHAIN_WARNING }), rows.filter({ hasText: "Chain root" })]) {
        await row.getByRole("button", { name: "Restore Chain root", exact: true }).click();
        await settle();
        const notice = page.locator(".arc-home-hidden [role=alert], .arc-home-hidden [role=status]");
        assert.deepEqual(await notice.allTextContents(), [], "Restore reports a problem");
    }
    await until("the hidden line gone", async () => await toggle.count() === 0, 15_000);
    await until("focus on a section heading after the last Restore",
        () => page.evaluate(() => document.activeElement?.classList.contains("arc-home-toggle")), 5_000);
}

// The switch decides where a task opens. Home, Tasks and Queue stay in the center either way. Projects lists no tasks.
async function checkTaskPlacement(chain) {
    await openHome();
    await setSwitch(false);
    await openTab("Tasks");
    const offTasks = await openAndReturn(`[data-arc-task]:has-text("${LATE_TASK}")`, LATE_TASK);
    await openHome();
    const offHome = await openAndReturn(`${warningId(chain[0])}`, "Chain root");
    assert.equal(offTasks.place, "center", "a Tasks row opens in the center");
    assert.equal(offHome.place, "center", "a Home task opens in the center with the switch off");

    arc("queue", "add", chain[1]);
    await openHome();
    await setSwitch(true);
    const onHome = await openAndReturn(`${warningId(chain[0])}`, "Chain root", "Home");
    assert.equal(onHome.place, "rightPane", "a Home task opens in the right pane with the switch on");
    assert.ok(onHome.listInCenter, "Home left the center");
    for (const [tab, selector] of [["Tasks", "[data-arc-task]"], ["Queue", ".arc-queue-task"]]) {
        await openTab(tab);
        await until(`rows on ${tab}`, async () => await shownCount(selector) > 0, 15_000);
        const row = page.locator(selector).filter({ visible: true }).first();
        const title = await row.evaluate((el) => el.title || el.querySelector("span").textContent.trim());
        const onTab = await openAndReturn(selector, title, tab);
        assert.equal(onTab.place, "rightPane", `a ${tab} task opens in the right pane with the switch on`);
        assert.ok(onTab.listInCenter, `${tab} left the center`);
    }
    await openHome();
    await setSwitch(false);
}

// Tasks keeps its search text while another tab is shown, and the filter still holds the chain tasks.
async function checkUnsavedFilter() {
    await openTab("Tasks");
    const search = () => page.locator('input[aria-label="Search tasks"]:visible');
    await search().fill("Chain");
    await settle();
    const filtered = await shownCount("[data-arc-task]");
    assert.equal(filtered, 4, `the filter shows ${filtered} rows, expected the four chain tasks`);
    await openHome();
    await openTab("Tasks");
    assert.equal(await search().inputValue(), "Chain", "the Tasks filter text was lost");
    assert.equal(await shownCount("[data-arc-task]"), filtered, "the filtered rows changed");
    await search().fill("");
    await settle();
}

async function runChecks(seed) {
    await check(1, checkNoProcessAtStart);
    await check(2, checkHomeBeforeAssessment);
    const assessed = await check(3, () => checkAssessment(seed));
    if (!assessed) {
        console.error(`Home text after check 3:\n${await cardText().catch(() => "(unreadable)")}`);
        return;
    }
    await check(4, checkCancelKeepsReport);
    await check(5, checkProviderError);
    await check(6, checkStale);
    await check(7, checkCounts);
    await check(8, () => checkWarningsId(seed));
    await check(9, checkOrderPersists);
    await check(10, checkSummaryFixed);
    await check(11, checkWidths);
    await check(12, checkMemory);
    await check(13, checkRightPaneSwitch);
    await check(14, checkConfigure);
    await check(15, () => checkMarks(seed));
    await check(16, () => checkTaskPlacement(seed.chain));
    await check(17, checkUnsavedFilter);
    await check(18, checkSavedArcWindowTabs);
    await check(19, checkNotRatedPart);
    await check(20, checkSecondChain);
    await check(21, () => checkFinishedCard(seed.chain));
}

// The Not rated part is the last step, so the Tasks filter it sets does not reach the checks above.
async function checkNotRatedPart() {
    await openHome();
    const part = homeLocator('.arc-home-priority-part[data-priority="0"]');
    const expected = Number.parseInt(await part.getAttribute("aria-label"), 10);
    await part.click();
    await until("the shown task rows", async () => (await shownCount("[data-arc-task]")) > 0, 15_000);
    await settle();
    const rows = await shownCount("[data-arc-task]");
    const footer = Number.parseInt(await shownText(".arc-task-foot"), 10);
    const priority = await shownText('[aria-label="Priority"]');
    console.log(`  Not rated part: ${expected} open, footer "${footer}", ${rows} rows, priority control "${priority}"`);
    assert.equal(health().unrated.length, expected, "the Not rated part against the unrated tasks in the CLI");
    assert.equal(rows, expected, `${rows} rows against the Not rated part's ${expected}`);
    assert.equal(footer, expected, `footer "${footer}" against the Not rated part's ${expected}`);
    assert.ok(priority.includes("No priority"), `priority filter "${priority}" does not read No priority`);
}

// Largest chains lists the recorded chains by how many tasks wait, with only the first one open.
async function checkSecondChain() {
    await openHome();
    await openAllSections();
    const toggles = homeLocator(".arc-home-chain-toggle");
    const names = (await toggles.locator(".arc-home-chain-name").allTextContents()).map(squash);
    assert.deepEqual(names, ["Release root", "Second root"], "chains in order of size");
    const states = () => toggles.evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-expanded")));
    assert.deepEqual(await states(), ["true", "false"], "only the first chain starts open");
    await toggles.nth(1).click();
    await settle();
    assert.deepEqual(await states(), ["true", "true"], "the second chain did not expand");
    const panel = page.locator(`[id="${await toggles.nth(1).getAttribute("aria-controls")}"]`);
    const steps = (await panel.locator(".arc-home-step-title").allTextContents()).map(squash);
    assert.deepEqual(steps, ["Second root", "Second middle", "Second top"], "the second chain's steps in work order");
    await shot("second-chain");
}

// Finishing the task behind the "Priorities are uneven" card turns the card into a tick row and counts it in the head.
async function checkFinishedCard(chain) {
    await openHome();
    await openAllSections();
    const cardsBefore = await homeLocator('[data-section="warnings"] .arc-home-todo-card').count();
    for (const transition of ["publish", "start", "done"]) arc("task", transition, chain[3]);
    await openHome();
    await openAllSections();
    await until("a tick row in Things to do", async () => (await homeLocator('[data-section="warnings"] .arc-home-done-row').count()) > 0, 20_000);
    const tail = squash(await homeLocator('[data-section="warnings"] .arc-home-section-count').textContent());
    assert.equal(tail, `1 of ${cardsBefore} done`, "the section head count");
    const cardsAfter = await homeLocator('[data-section="warnings"] .arc-home-todo-card').count();
    assert.equal(cardsAfter, cardsBefore - 1, "the finished card is still a card");
    await homeLocator('[data-section="warnings"] .arc-home-done-row').first().scrollIntoViewIfNeeded();
    await shot("finished-task-row");
}

// An older layout can hold several Arc window tabs. Arc fills the area, so the shown one opens as the page.
async function checkSavedArcWindowTabs() {
    const layout = {
        version: 2,
        locations: { sidebar: { visible: true, size: 256 }, rightPane: { visible: true, size: 440 }, panel: { visible: false, size: 240 } },
        containerLocation: {}, pageAreas: {}, containerOrder: { sidebar: [], rightPane: [], panel: [] }, viewContainer: {}, viewOrder: {},
        hiddenContainers: [],
        panes: {
            center: { tabs: [{ id: "tab.1", container: "core.route", route: { kind: "arcHome" } }, { id: "tab.2", container: "core.route", route: { kind: "arcProjects" } }], active: "tab.2" },
            rightPane: { tabs: [], active: null },
        },
        recentTabs: ["tab.2", "tab.1"], tabSeq: 2, hiddenViews: [], collapsedViews: [], arcGroupCollapsed: false, generated: {},
    };
    await closeApp(app);
    writeFileSync(join(trial.home, "machine", "desktop", "layout.json"), JSON.stringify(layout), { mode: 0o600 });
    await launchApp();
    await page.locator('.arc-frame:visible[data-tab="Projects"]').waitFor({ timeout: 20_000 });
    assert.equal(await page.locator('[data-switcher="center"] .switcher-item:visible').count(), 0, "tabs shown over Arc");
    assert.equal(await page.locator('[data-location="rightPane"]:visible').count(), 0, "the right pane shown beside Arc");
    await setSwitch(true);
    await openTab("Tasks");
    await until("task rows in Arc", async () => await shownCount("[data-arc-task]") > 0, 15_000);
    const row = page.locator("[data-arc-task]").filter({ visible: true }).first();
    const title = await row.evaluate((el) => el.title || el.querySelector("span").textContent.trim());
    const opened = await openAndReturn("[data-arc-task]", title, "Tasks");
    assert.equal(opened.place, "rightPane", "the task opened in the center");
    await setSwitch(false);
}

function printReport(startedAt) {
    const distBytes = statSync(join(trial.root, "clients", "desktop", "dist", "main.js")).size;
    console.log("\nCheck results:");
    for (const number of Object.keys(NAMES).map(Number)) {
        const result = results.find((item) => item.number === number) ?? { status: "not run" };
        const mark = { passed: "✅", failed: "❌" }[result.status] ?? "⚠️";
        console.log(`${mark} ${number}. ${NAMES[number]}${result.detail ? ` (${result.detail})` : ""} [${result.status}]`);
    }
    console.log("\nWidths:");
    console.table(widths);
    console.log(`Assess pressed to report: ${timing.assessSeconds?.toFixed(1) ?? "not measured"} s`);
    console.log(`Screenshots: ${shots.length ? shots.join(", ") : "none"}`);
    console.log(`dist/main.js: ${distBytes} bytes`);
    const pids = [...launched, trial.hostPid()].filter(Number.isInteger);
    console.log(`Processes started: ${pids.join(", ") || "none"}; still alive after cleanup: ${aliveProcesses(pids).join(", ") || "none"}`);
    console.log(`Seconds: ${((Date.now() - startedAt) / 1000).toFixed(0)}`);
}

const startedAt = Date.now();
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
configureFauxHome(trial.home, provider.port, "auto", []);
try {
    const seed = seedTasks(arc);
    await launchApp();
    originalSize = await contentSize(app);
    await runChecks(seed);
} finally {
    for (const number of Object.keys(NAMES).map(Number)) {
        if (!results.some((item) => item.number === number)) results.push({ number, status: "not run" });
    }
    provider.close();
    await trial.cleanup();
    printReport(startedAt);
}
if (results.some((result) => result.status !== "passed")) process.exitCode = 1;
