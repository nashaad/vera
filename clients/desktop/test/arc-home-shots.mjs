// Pictures of Arc Home in the desktop shell, with the design prototype's example data.
// Home shows the assessment only when homeAssessment is true: change its default in
// clients/ui/src/pages/arc/ArcShellPage.tsx and build before running this.
// Run with: HOME_SHOTS=<folder> node clients/desktop/test/arc-home-shots.mjs

import assert from "node:assert/strict";
import { mkdirSync, openSync, readSync, closeSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";

import { configureFauxHome, until } from "./faux-home.mjs";
import {
    aliveProcesses, createNote, fitCenter, makeArc, resize, settle, startProvider,
} from "./arc-home-support.mjs";
import { openArcTab } from "./arc-nav.mjs";
import { closeApp, COUNT_PROCESSES, startTrial } from "./trial.mjs";

export const DESIGN_SUMMARY = "No P1 is in progress. Work on key access is holding up the webhook move and, in turn, the settings editor.";

// Design ids, as the prototype names them: [id, priority (0 is untriaged), title, body, depends on, project, status, is a todo].
const DESIGN_TASKS = [
    [340, 1, "Restrict access to provider keys", "A command can read keys from the environment. Limit access to approved values and test with disposable credentials."],
    [392, 2, "Move the Slack webhook out of config.json", "The webhook is visible in config exports. Wait for mbp-340 before changing how it is stored.", [340]],
    [393, 3, "Edit configuration in Settings", "Let people edit settings without exposing credentials or accidentally overwriting valid values.", [392]],
    [1203, 2, "Keep approval prompts from consuming chat input", "A digit meant for chat selected automatic approvals. Test typed text and paste as the prompt opens."],
    [167, 3, "Check Enter when a prompt opens", "Text was dropped and Enter answered the approval instead. Verify whether this still happens."],
    [163, 2, "Rotate exposed credentials", "Logs were cleaned after several keys were exposed. Confirm revocation and check that replacement values work."],
    [445, 3, "Compare lead and worker setups", "Run a controlled trial on tasks that separate the two approaches. Record quality and cost.", [], "Vera AI Labs", "in_progress"],
    [446, 5, "Evaluate the reversed lead and worker setup", "Wait for mbp-445 to finish before building the alternative setup. Record which approach performed better."],
    [1250, 0, "Refresh the Notes preview after outside edits", "A note may show stale text when it is rewritten by another process. Compare the editor and preview."],
    [1161, 0, "Clean up desktop memory test instructions", "Polish the examples and update the measurement steps for current builds."],
    [98, 0, "Protect the final save when Notes quits", "Data loss risk. Quitting while a save is in flight can discard the most recent edit. Reproduce on a disposable note."],
    [1137, 0, "Explore model blends", "Parked idea. Try switching providers after a failed request when experiments resume.", [], "General", "draft"],
    [429, 1, "Read and search Notes from the terminal", "Add a read-only path for finding notes and retrieving individual sections."],
    [510, 1, "Support multiple working folders", "Define how a session resolves paths when more than one folder is open."],
    [418, 1, "Fix failed image attachments", "Test a file-only message and a mixed text and image message."],
    [478, 2, "Review Notes editing behavior", "Check editing, navigation and recovery with long notes.", [], "General", "in_progress"],
    [435, 2, "Reconcile session totals", "Compare the session index with the transcripts that are still available.", [], "General", "ready"],
    [1197, 3, "Package the Windows desktop app", "Check an install, a first turn and an upgrade on a clean machine."],
    [490, 3, "Store and refresh provider data", "Keep the previous usable catalog when a download fails."],
    [491, 3, "Read model limits from the catalog", "Resolve model names, supported effort levels and limits.", [490]],
    [492, 3, "Remove duplicate provider configuration", "Resolve provider details through the shared catalog.", [491]],
    [493, 4, "Show which connection a model uses", "Include the active connection in the model picker.", [492]],
    [494, 4, "Add provider logos to the catalog", "Use the icons supplied by the catalog when present.", [493]],
    [413, 3, "Wait for a session to finish", "Return when a session is idle or needs input."],
    [414, 3, "Read the last session response", "Expose the last finished response for a controller.", [413]],
    [415, 3, "Watch session state changes", "Report transitions without replaying old events.", [413, 414]],
    [711, 3, "Search historical session events", "Find sessions by provider, tool and outcome. Keep a source reference.", [], "Vera AI Labs"],
    [713, 3, "Follow live session changes", "Read only newly appended events and keep the state bounded.", [], "Vera AI Labs"],
    [753, 3, "Test camera readability", "Check how reliably the camera reads text on a phone screen.", [], "Mum Cube", "ready"],
    [754, 4, "Check button reach with a cardboard model", "Test reach and stand height before committing to an enclosure.", [], "Mum Cube"],
    [755, 3, "Build the first enclosure", "Test the button, camera position and stand together.", [754, 753], "Mum Cube"],
    [742, 3, "Index track metadata", "Measure how long a library scan takes. Keep cached results for unchanged tracks.", [], "Cratejunkie"],
    [743, 3, "Preview detected sections", "Use the library index to move between detected track sections.", [742], "Cratejunkie"],
    [744, 4, "Generate mix candidates", "Compare candidate matches across the library.", [742], "Cratejunkie"],
    [1222, 3, "Redact sensitive configuration values", "Redact credentials in output. This does not rotate any existing keys.", [], "General", "done"],
    [1234, 2, "Review Bash permission gaps", "Check shell grants and the sandbox allowlist.", [], "General", "done"],
    [716, 4, "Reload the extension in a trial browser", "", [], "General", "ready", true],
    [635, 5, "Read the architecture notes", "", [], "General", "ready", true],
];

const DESIGN_PROJECTS = ["Vera AI Labs", "Mum Cube", "Cratejunkie"];
const DESIGN_QUEUE = [429, 478, 1197];
const DESIGN_NOTES = [
    { title: "Credentials and access", body: "Keep credentials private. Verify key isolation before exposing configuration in the desktop app.", use: true },
    { title: "Notes reliability", body: "Do not lose unsaved edits when the Notes editor closes.", use: true },
    { title: "Physical prototype", body: "Test camera legibility and button reach before building the enclosure.", use: false },
];
const SET_ASIDE = 1137;
const DESIGN_THEME = "solarized-purple";
const WIDTH_PICTURES = [320, 440, 612, 840];
const FRAME_WIDTH = 850;
const TABS = ["Tasks", "Queue", "Epics", "Projects", "Todos"];

// Design statuses map to the CLI status words: draft, ready, in_progress and done.
export function seedDesignHome(arc) {
    for (const name of DESIGN_PROJECTS) arc("project", "new", name, "--json");
    const shortOf = new Map();
    for (const [designId, priority, title, body = "", , project = "General", status = "draft", todo = false] of DESIGN_TASKS) {
        const args = todo
            ? ["todo", "new", title, "--status", status, "--json"]
            : ["task", "new", title, "--project", project, "--status", status, "--json"];
        if (priority > 0) args.push("--priority", String(priority));
        if (body !== "") args.push("--body", body);
        shortOf.set(designId, shortIdOf(JSON.parse(arc(...args))));
    }
    for (const [designId, , , , deps = []] of DESIGN_TASKS) {
        for (const dependency of deps) arc("task", "dependency", "add", shortOf.get(designId), shortOf.get(dependency));
    }
    for (const designId of DESIGN_QUEUE) arc("queue", "add", shortOf.get(designId));
    return shortOf;
}

function shortIdOf(created) {
    const record = created.task ?? created.todo ?? created;
    assert.ok(record.shortId, `short id missing from ${JSON.stringify(created)}`);
    return record.shortId;
}

// The scripted report: the design's warnings, suggestions and proposed priorities, with this trial's ids.
export function designAnswer(shortOf) {
    const id = (designId) => shortOf.get(designId);
    return JSON.stringify({
        summary: DESIGN_SUMMARY,
        warnings: [
            {
                kind: "recurring_failure", title: "Accidental approvals",
                explanation: "Reports describe chat input answering an approval prompt. Check whether typed text can change the approval mode.",
                taskIds: [id(1203), id(167)],
            },
            {
                kind: "neglected_foundation", title: "Credentials may still be active",
                explanation: "Cleaning old logs does not revoke keys. Check which credentials still need rotation.",
                taskIds: [id(163)],
            },
            {
                kind: "uneven_progress", title: "Unsaved work may be lost",
                explanation: "A report describes edits being discarded. Reproduce with a disposable copy before relying on the save.",
                taskIds: [id(98)],
            },
        ],
        links: [],
        related: [],
        suggestions: [
            { taskId: id(SET_ASIDE), title: "Explore model blends", reason: "Parked until experiments resume." },
            { taskId: id(340), title: "Restrict access to provider keys", reason: "The webhook move waits on it." },
            { taskId: id(1203), title: "Keep approval prompts from consuming chat input", reason: "It has the open approval report." },
        ],
        proposedPriorities: [
            { taskId: id(1250), priority: 1, reason: "A stale preview hides edits from the person reading it." },
            { taskId: id(98), priority: 1, reason: "Unsaved edits can be lost on quit." },
            { taskId: id(1161), priority: 4, reason: "A cleanup task with no deadline." },
        ],
    });
}

// Width and height of a PNG, read from its header.
function pngSize(path) {
    const fd = openSync(path, "r");
    const header = Buffer.alloc(24);
    readSync(fd, header, 0, 24, 0);
    closeSync(fd);
    return { width: header.readUInt32BE(16), height: header.readUInt32BE(20) };
}

// Saves one picture and returns its name and pixel size for the report.
export class Shots {
    constructor(page, folder) {
        this.page = page;
        this.folder = folder;
        this.saved = [];
    }

    async frame(name) {
        const path = join(this.folder, `${name}.png`);
        await this.page.mouse.move(0, 0);
        await this.page.locator(".arc-frame:visible").screenshot({ path });
        this.record(name, path);
    }

    async window(name) {
        const path = join(this.folder, `${name}.png`);
        await this.page.mouse.move(0, 0);
        await this.page.screenshot({ path });
        this.record(name, path);
    }

    record(name, path) {
        const { width, height } = pngSize(path);
        this.saved.push({ name, width, height });
        console.log(`saved ${name}: ${width} x ${height}`);
    }
}

async function showSidebar(page) {
    if (!(await page.locator('[data-location="sidebar"]').isVisible())) {
        await page.locator('[data-header-toggle="sidebar"]').first().click();
    }
    await settle();
}

// Opens the sidebar only long enough to reach an Arc tab, then folds it again.
async function openTab(page, name) {
    await showSidebar(page);
    await openArcTab(page, name);
}

async function openHome(page) {
    await openTab(page, "Home");
    await page.locator(".arc-home-page:visible").waitFor({ timeout: 20_000 });
}

// The design is drawn in this theme.
async function chooseDesignTheme(page) {
    await showSidebar(page);
    await page.locator('button[data-page="settings"]').click();
    await page.locator(`[data-theme-card="${DESIGN_THEME}"]`).click();
    await until("the design's theme", () => page.evaluate((name) => document.documentElement.getAttribute("data-theme") === name, DESIGN_THEME), 10_000);
}

async function setSidebar(page, shown) {
    if ((await page.locator('[data-location="sidebar"]').isVisible()) !== shown) {
        await page.locator('[data-header-toggle="sidebar"]').first().click();
    }
    await settle();
}

async function setRightPane(page, shown) {
    if ((await page.locator('[data-location="rightPane"]').isVisible()) !== shown) {
        await page.locator('[data-header-toggle="rightPane"]').first().click();
    }
    await settle();
}

// Opens or closes every Home section, one toggle at a time, since each click re-renders the list.
async function setSections(page, expanded) {
    for (let i = 0; i < 8; i += 1) {
        const toggle = page.locator(`.arc-home-toggle[aria-expanded=${!expanded}]`).first();
        if (await toggle.count() === 0) return;
        await toggle.click();
        await settle(200);
    }
    throw new Error(`sections did not all ${expanded ? "open" : "close"}`);
}

// Grows the window until the Arc page shows all of its content without scrolling, or as much as the screen allows.
async function fitWholePage(page, app) {
    const needed = await page.evaluate(() => {
        const scroll = [...document.querySelectorAll(".arc-page-scroll")].find((el) => el.getClientRects().length > 0);
        return scroll.scrollHeight + (window.innerHeight - scroll.clientHeight);
    });
    await resize(app, { height: needed });
    const cut = await page.evaluate(() => {
        const scroll = [...document.querySelectorAll(".arc-page-scroll")].find((el) => el.getClientRects().length > 0);
        return scroll.scrollHeight - scroll.clientHeight;
    });
    if (cut > 0) console.log(`  the page still scrolls by ${cut} px at ${needed} px high`);
    await scrollArcPage(page, "top");
}

async function scrollArcPage(page, end) {
    await page.evaluate((end) => {
        const scroll = [...document.querySelectorAll(".arc-page-scroll")].find((el) => el.getClientRects().length > 0);
        scroll.scrollTop = end === "top" ? 0 : scroll.scrollHeight;
    }, end);
    await settle(200);
}

// One picture from the top, and a second from the bottom when the page is taller than the window.
async function pictureWholePage(page, app, shots, name) {
    await fitWholePage(page, app);
    await shots.frame(name);
    const scrolls = await page.evaluate(() => {
        const scroll = [...document.querySelectorAll(".arc-page-scroll")].find((el) => el.getClientRects().length > 0);
        return scroll.scrollHeight > scroll.clientHeight;
    });
    if (!scrolls) return;
    await scrollArcPage(page, "bottom");
    await shots.frame(`${name}-bottom`);
    await scrollArcPage(page, "top");
}

// Opening Notes folds the sidebar away, so it is shown again before each note.
async function createNotes(page) {
    for (const note of DESIGN_NOTES) {
        await showSidebar(page);
        await createNote(page, note.title, note.body);
    }
    await showSidebar(page);
}

// Sets the first suggestion aside until it is restored, so the hidden line has a task to show.
async function setFirstSuggestionAside(page, title) {
    const panel = page.locator('[data-section="suggested"]');
    if ((await panel.locator(".arc-home-toggle").getAttribute("aria-expanded")) !== "true") await panel.locator(".arc-home-toggle").click();
    await panel.getByRole("button", { name: title, exact: true }).waitFor({ timeout: 15_000 });
    await panel.getByRole("button", { name: "Not now", exact: true }).click();
    const sheet = page.locator('[data-overlay="arc-snooze"]');
    await sheet.getByLabel("Return", { exact: true }).selectOption("restore");
    await sheet.getByRole("button", { name: "Hide", exact: true }).click();
    await sheet.waitFor({ state: "detached", timeout: 10_000 });
    await panel.getByRole("button", { name: title, exact: true }).waitFor({ state: "detached", timeout: 10_000 });
}

async function chooseNotes(page) {
    await openHome(page);
    await page.locator(".arc-home-configure").click();
    const sheet = page.locator('[data-overlay="arc-configure"]');
    await sheet.waitFor({ timeout: 10_000 });
    const search = sheet.getByRole("searchbox", { name: "Search notes" });
    for (const note of DESIGN_NOTES.filter((item) => item.use)) {
        await search.fill(note.title);
        await sheet.getByRole("checkbox", { name: note.title, exact: true }).check({ timeout: 15_000 });
    }
    await sheet.getByRole("button", { name: "Save selection", exact: true }).click();
    await page.locator(".arc-home-configure").filter({ hasText: /Configure.*2/ }).waitFor({ timeout: 10_000 });
}

async function assess(page, provider, shortOf) {
    provider.state.answer = designAnswer(shortOf);
    await page.getByRole("button", { name: "Assess", exact: true }).click();
    await until("the finished report", async () => (await page.locator(".arc-home-lead").textContent()).includes(DESIGN_SUMMARY), 90_000);
}

async function pictureHomeSections(page, app, shots) {
    await fitCenter(page, app, FRAME_WIDTH);
    await setSections(page, true);
    await pictureWholePage(page, app, shots, "built-home-open");
    await setSections(page, false);
    await pictureWholePage(page, app, shots, "built-home-closed");
    await setSections(page, true);
}

async function pictureWidths(page, app, shots) {
    for (const width of WIDTH_PICTURES) {
        await fitCenter(page, app, width);
        await pictureWholePage(page, app, shots, `built-home-${width}`);
    }
    await fitCenter(page, app, FRAME_WIDTH);
}

async function pictureDialogs(page, shots) {
    const sheet = page.locator('[data-overlay="arc-configure"]');
    await page.locator(".arc-home-configure").click();
    await sheet.waitFor({ timeout: 10_000 });
    await shots.window("built-dialog-configure");
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "detached", timeout: 10_000 });

    await page.getByRole("button", { name: /^Triage \d+ tasks?$/ }).click();
    const triage = page.locator('[data-overlay="arc-triage"]');
    await triage.waitFor({ timeout: 10_000 });
    await shots.window("built-dialog-triage");
    await page.keyboard.press("Escape");
    await triage.waitFor({ state: "detached", timeout: 10_000 });

    await page.locator('button[aria-label^=\'Later: \']').first().click();
    const snooze = page.locator('[data-overlay="arc-snooze"]');
    await snooze.waitFor({ timeout: 10_000 });
    await shots.window("built-dialog-snooze");
    await page.keyboard.press("Escape");
    await snooze.waitFor({ state: "detached", timeout: 10_000 });
}

async function pictureTabs(page, app, shots) {
    for (const name of TABS) {
        await openTab(page, name);
        await fitCenter(page, app, FRAME_WIDTH);
        await shots.frame(`built-${name.toLowerCase()}`);
    }
}

// The switch sends a suggested task to the right pane; Home stays in the center at 612 px.
async function pictureRightPane(page, app, shots) {
    await openHome(page);
    await setSections(page, true);
    const switchControl = page.locator(".arc-frame:visible").getByRole("switch", { name: "Open tasks in right pane" });
    if ((await switchControl.getAttribute("aria-checked")) !== "true") await switchControl.click();
    await setRightPane(page, true);
    await fitCenter(page, app, 612);
    const suggestion = page.locator('[data-section="suggested"] .arc-home-title-link').first();
    const title = (await suggestion.textContent()).trim();
    await suggestion.click();
    await page.locator('[data-placement="rightPane"]:not([hidden])').getByText(title, { exact: false }).first().waitFor({ timeout: 15_000 });
    await settle();
    await shots.window("built-home-pane");
}

export async function takeHomeShots(page, app, shortOf, provider, folder) {
    mkdirSync(folder, { recursive: true });
    const shots = new Shots(page, folder);
    await chooseDesignTheme(page);
    await createNotes(page);
    await chooseNotes(page);
    await assess(page, provider, shortOf);
    await setFirstSuggestionAside(page, DESIGN_TASKS.find((item) => item[0] === SET_ASIDE)[2]);
    await openHome(page);
    await setSidebar(page, false);
    await setRightPane(page, false);
    await pictureHomeSections(page, app, shots);
    await pictureWidths(page, app, shots);
    await openHome(page);
    await fitCenter(page, app, FRAME_WIDTH);
    await page.locator(".arc-home-hidden-toggle").click();
    await page.locator(".arc-home-hidden").scrollIntoViewIfNeeded();
    await shots.frame("built-hidden");
    await page.locator(".arc-home-hidden-toggle").click();
    await openHome(page);
    await setSidebar(page, false);
    await fitCenter(page, app, FRAME_WIDTH);
    await setSections(page, true);
    await fitWholePage(page, app);
    await pictureDialogs(page, shots);
    await pictureTabs(page, app, shots);
    await openHome(page);
    await setSidebar(page, false);
    await pictureRightPane(page, app, shots);
    return shots.saved;
}

async function main() {
    const folder = process.env.HOME_SHOTS;
    assert.ok(folder, "HOME_SHOTS must name the folder for the pictures");
    const trial = startTrial();
    const arc = makeArc(trial, `${basename(trial.root)} e2e`);
    const provider = await startProvider();
    const launched = [];
    let app;
    let saved = [];
    try {
        configureFauxHome(trial.home, provider.port, "auto", []);
        const shortOf = seedDesignHome(arc);
        app = await trial.launch({ args: COUNT_PROCESSES });
        launched.push(app.process().pid);
        const page = await app.firstWindow();
        await page.waitForSelector(".app[data-sessions]", { timeout: 45_000 }).catch(async (error) => {
            console.log(`window text at launch: ${(await page.locator("body").innerText().catch(() => "unreadable")).slice(0, 600)}`);
            throw error;
        });
        await trial.waitForHost();
        const theme = await page.evaluate(() => document.documentElement.getAttribute("data-theme"));
        console.log(`theme at start: ${theme}`);
        saved = await takeHomeShots(page, app, shortOf, provider, folder).catch(async (error) => {
            await page.screenshot({ path: join(folder, "failed.png") }).catch(() => {});
            throw error;
        });
    } finally {
        const hostPid = trial.hostPid();
        if (app) await closeApp(app);
        provider.close();
        await trial.cleanup();
        const pids = [...launched, hostPid].filter(Number.isInteger);
        console.log(`pictures: ${saved.map((item) => `${item.name} ${item.width}x${item.height}`).join(", ") || "none"}`);
        console.log(`processes started: ${pids.join(", ") || "none"}; still alive: ${aliveProcesses(pids).join(", ") || "none"}`);
    }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
    await main();
}
