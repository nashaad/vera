// Opening items from outside the window: `vera open` and vera:// links reach a real desktop window, against a trial home.
// Set VERA_OPEN_SHOTS to a folder to keep the screenshots. Run with: node clients/desktop/test/open-items.e2e.mjs
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { spawnSync } from "node:child_process";
import { basename, join } from "node:path";
import { performance } from "node:perf_hooks";

import { configureFauxHome, streamChunk, until } from "./faux-home.mjs";
import { closeApp, MODIFIER, press, startTrial } from "./trial.mjs";

const REPLY = "The crow has the map.";
const SHELL = join(import.meta.dirname, "open-items-shell.cjs");
const SHOTS = process.env.VERA_OPEN_SHOTS;
const TASK_TITLE = "Open trial task";
const NOTE_ONE = "Open note one";
const NOTE_TWO = "Open note two";
const NOT_A_LINK = "This link does not name a task, note or chat.";
const NO_WINDOW = "No Vera window is open.";
const HOST_STOPPED = "The host is not running.";

const provider = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
        if (request.method === "GET") {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify({ data: [{ id: "crow-0" }] }));
            return;
        }
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(streamChunk("crow-0", { content: REPLY }));
        response.write(streamChunk("crow-0", {}, "stop"));
        response.end("data: [DONE]\n\n");
    });
});

const trial = startTrial();
// The dev label carries the build id, so that the host and the command agree on it.
const DEV_INSTANCE = `${basename(trial.root)} ${buildId()}`;
const shellPrefix = join(trial.trialRoot, "shell-prefix");
mkdirSync(shellPrefix, { recursive: true });
const state = { task: "", n1: "", n2: "", c1: "", c2: "" };

// A packed release in the checkout is what runs, so its id comes first.
function buildId() {
    const manifest = join(trial.root, "dist", "release", "manifest.json");
    if (existsSync(manifest)) return JSON.parse(readFileSync(manifest, "utf8")).build_id;
    const status = spawnSync("bun", ["run", "dev:tui", "--status"], { cwd: trial.root, encoding: "utf8" });
    const line = /^Build: (.+)$/m.exec(status.stdout);
    assert.ok(line, status.stderr);
    return line[1];
}

function vera(...args) {
    const started = performance.now();
    const result = spawnSync("bun", [join(trial.root, "clients", "cli", "main.ts"), ...args], {
        cwd: trial.root,
        env: { ...process.env, VERA_HOME: trial.home, VERA_DEV_INSTANCE: DEV_INSTANCE },
        encoding: "utf8",
    });
    return { status: result.status, stdout: result.stdout.trim(), stderr: result.stderr.trim(), ms: performance.now() - started };
}

function arc(...args) {
    const result = vera("arc", ...args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
}

function expectOpened(id) {
    const result = vera("open", id);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, `Opened ${id}.`);
    return result;
}

function expectFailed(text, message) {
    const result = vera("open", text);
    assert.equal(result.status, 1, `exit ${result.status} for ${text}: ${result.stdout}`);
    assert.ok(result.stderr.length > 0 && (message === undefined || result.stderr.includes(message)), `stderr was ${JSON.stringify(result.stderr)}`);
    return result;
}

async function openWindow(env = {}) {
    const app = await trial.launch({ args: ["-r", SHELL], env: { VERA_TEST_SHELL_PREFIX: shellPrefix, VERA_DEV_INSTANCE: DEV_INSTANCE, ...env } });
    const page = await app.firstWindow();
    await page.waitForSelector(".app[data-sessions]", { timeout: 45_000 });
    await trial.waitForHost();
    return { app, page };
}

async function tabSnapshot(page) {
    return page.evaluate(() => {
        const visible = (element) => element.getClientRects().length > 0;
        const tabs = [...document.querySelectorAll('[data-switcher] [role="tab"][data-tab]')];
        return {
            count: tabs.length,
            selected: tabs.filter((tab) => tab.getAttribute("aria-selected") === "true" && visible(tab)).map((tab) => tab.getAttribute("aria-label")),
        };
    });
}

async function expectSelected(page, name) {
    try {
        await until(`${name} to be the visible tab`, async () => (await tabSnapshot(page)).selected.some((label) => label.includes(name)), 15_000);
    } catch (error) {
        console.error("SNAPSHOT", JSON.stringify(await tabSnapshot(page)), "TITLE", await page.title().catch(() => "?"), "URL-ish", await page.locator(".app").first().getAttribute("class").catch(() => "?"));
        throw error;
    }
}

// The note's own title, because every Notes tab has the same name.
async function expectNote(page, title) {
    const name = page.frameLocator('iframe.browser-frame[title="Notes"]:visible').first().locator(".notes-title");
    await until(`${title} to be the open note`, async () => await name.count() > 0 && await noteTitle(name) === title, 15_000);
}

function noteTitle(name) {
    return name.first().evaluate((element) => "value" in element ? element.value : element.textContent);
}

// The session on screen, because two chats can share a title.
async function expectChat(page, id) {
    const transcript = page.locator(".transcript-scroll:visible");
    await until(`chat ${id} to be on screen`, async () => await transcript.count() > 0 && await transcript.first().getAttribute("data-session") === id, 15_000);
}

async function expectCount(page, count) {
    const snapshot = await tabSnapshot(page);
    assert.equal(snapshot.count, count, `tab count ${snapshot.count}, expected ${count}`);
}

async function shot(page, name) {
    if (SHOTS === undefined) return;
    mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: join(SHOTS, `${name}.png`) });
}

async function sendLink(app, link) {
    await app.evaluate(({}, text) => globalThis.veraTestSendLink(text), link);
}

async function closeAllTabs(page) {
    for (let attempt = 0; attempt < 30; attempt += 1) {
        const close = page.locator('[data-switcher="center"] button[data-close]').first();
        if (await close.count() === 0) return;
        await close.click();
        await new Promise((resolve) => setTimeout(resolve, 150));
    }
    throw new Error("Content tabs would not close.");
}

async function seedNotes(page) {
    const entry = page.locator('[data-extension-page="/x/vera.notes/notes"]');
    await entry.waitFor({ timeout: 45_000 });
    await entry.click();
    const notes = page.frameLocator('iframe.browser-frame[title="Notes"]:visible').first();
    await notes.locator(".notes-page").waitFor({ timeout: 30_000 });
    for (const title of [NOTE_ONE, NOTE_TWO]) {
        const root = notes.locator('.notes-tree-item[data-key=""]').first();
        await root.click({ button: "right" });
        await notes.getByRole("menuitem", { name: "New note", exact: true }).click();
        const name = notes.locator(".notes-title");
        await notes.getByRole("tab", { name: "Untitled note" }).waitFor({ timeout: 30_000 });
        await name.fill(title);
        await name.press("Enter");
        await notes.locator(".notes-tree-item").filter({ hasText: title }).first().waitFor({ timeout: 30_000 });
    }
    return notes;
}

async function noteIdOf(notes, title) {
    await notes.locator(".notes-tree-item").filter({ hasText: title }).first().click();
    await notes.locator("iframe.notes-tab-editor:visible").waitFor({ timeout: 15_000 });
    const src = await notes.locator("iframe.notes-tab-editor:visible").getAttribute("src");
    return new URL(src, "http://localhost").searchParams.get("note");
}

async function newChat(app, page, text) {
    await press(app, "N", [MODIFIER]);
    const input = page.locator(".composer-input:visible");
    await input.fill(text);
    await input.press("Enter");
    await page.locator(".transcript-scroll:visible").getByText(REPLY, { exact: true }).waitFor({ timeout: 30_000 });
    const id = await page.locator(".transcript-scroll:visible").getAttribute("data-session");
    const selected = page.locator('[data-switcher="center"] [role="tab"][aria-selected="true"]');
    await until("the chat tab to take its reply title", async () => {
        const label = await selected.getAttribute("aria-label");
        return label !== null && label !== text;
    }, 15_000);
    return id;
}

async function seed(app, page) {
    const created = JSON.parse(arc("task", "new", TASK_TITLE, "--json"));
    state.task = created.shortId;
    assert.ok(state.task, "the task id is missing");
    const notes = await seedNotes(page);
    state.n1 = await noteIdOf(notes, NOTE_ONE);
    state.n2 = await noteIdOf(notes, NOTE_TWO);
    const chatOne = await newChat(app, page, "Count the doubloons");
    const chatTwo = await newChat(app, page, "Map the reef");
    Object.assign(state, { c1: chatOne, c2: chatTwo });
    await closeAllTabs(page);
}

async function caseOpenNotYetOpen(page) {
    const items = [
        [state.task, () => expectSelected(page, state.task)],
        [state.n1, () => expectNote(page, NOTE_ONE)],
        [state.c1, () => expectChat(page, state.c1)],
    ];
    for (const [id, expectShown] of items) {
        const before = await tabSnapshot(page);
        expectOpened(id);
        await expectShown();
        const after = await tabSnapshot(page);
        assert.equal(after.count, before.count + 1, `${id} added ${after.count - before.count} tabs`);
    }
    await shot(page, "case1-task");
}

async function caseOpenAgain(page) {
    await expectCount(page, 3);
    expectOpened(state.task);
    await expectSelected(page, state.task);
    expectOpened(state.n1);
    await expectNote(page, NOTE_ONE);
    expectOpened(state.c1);
    await expectChat(page, state.c1);
    await expectCount(page, 3);
}

async function caseHiddenPane(app, page) {
    const beforeHide = await tabSnapshot(page);
    await page.getByRole("tab", { name: "Notes", exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Move to side pane" }).click();
    await page.locator('[data-switcher="rightPane"] [role="tab"]').filter({ hasText: "Notes" }).first().waitFor({ timeout: 15_000 });
    await page.getByRole("banner").getByRole("button", { name: "Toggle Right Pane" }).click();
    await page.locator('[data-location="rightPane"]:visible').waitFor({ state: "detached", timeout: 15_000 });
    expectOpened(state.n1);
    await page.locator('[data-location="rightPane"]:visible').waitFor({ timeout: 15_000 });
    await expectNote(page, NOTE_ONE);
    assert.equal((await tabSnapshot(page)).count, beforeHide.count, "the reopened note changed the tab count");
}

function caseTimingWindowOpen() {
    const times = [];
    for (let run = 0; run < 3; run += 1) times.push(Math.round(expectOpened(state.task).ms));
    console.log(`vera open with the window open, ms: ${times.join(", ")}`);
}

async function caseForms(page) {
    const before = await tabSnapshot(page);
    const link = vera("open", `vera://task/${state.task}`);
    assert.equal(link.status, 0, link.stderr);
    assert.equal(link.stdout, `Opened ${state.task}.`);
    await expectSelected(page, state.task);
    expectOpened(state.c2);
    await expectChat(page, state.c2);
    assert.equal((await tabSnapshot(page)).count, before.count + 1, "the chat was not added once");
}

function caseUnknownIds() {
    const prefix = state.c1.slice(0, state.c1.length - 17);
    expectFailed("mbp-999999", "There is no task mbp-999999.");
    expectFailed("note_00000000000000000000000000", "There is no note with that id.");
    expectFailed(`${prefix}-0000000000000000`, "There is no chat with that id.");
}

async function caseOpenOverSheets(app, page) {
    await press(app, "K", [MODIFIER]);
    const palette = page.getByRole("textbox", { name: "Command palette" });
    await palette.waitFor({ timeout: 15_000 });
    expectOpened(state.task);
    await expectSelected(page, state.task);
    await palette.waitFor({ state: "detached", timeout: 15_000 });

    expectOpened(state.c1);
    await expectChat(page, state.c1);
    await press(app, "K", [MODIFIER]);
    await palette.fill("rename");
    await page.locator('[data-command="session.rename"]').first().click();
    const rename = page.getByRole("dialog", { name: "Rename the session" });
    await rename.getByRole("textbox").fill("A name for the first chat");
    expectOpened(state.c2);
    await expectChat(page, state.c2);
    await rename.waitFor({ state: "detached", timeout: 15_000 });
}

function caseNoId() {
    expectFailed("not an id at all", "No task, note or chat is called");
    const none = vera("open");
    assert.equal(none.status, 1);
    assert.ok(none.stderr.includes("Usage: vera open"), none.stderr);
    console.log(`vera open --help: exit ${vera("open", "--help").status}`);
}

async function caseLinks(app, page) {
    await sendLink(app, `vera://task/${state.task}`);
    await expectSelected(page, state.task);
    await sendLink(app, `vera://note/${state.n2}`);
    await expectNote(page, NOTE_TWO);
    await sendLink(app, `vera://chat/${state.c2}`);
    await expectChat(page, state.c2);
    await sendLink(app, "vera://task/mbp-999999");
    await page.getByText("There is no task mbp-999999.").waitFor({ timeout: 15_000 });
    await shot(page, "case7-unknown-link");
}

async function caseMalformedLinks(app, page) {
    for (const link of ["vera://task/", "vera://settings/x", "https://example.com"]) {
        const before = await tabSnapshot(page);
        await sendLink(app, link);
        await page.getByText(NOT_A_LINK).first().waitFor({ timeout: 15_000 });
        assert.deepEqual(await tabSnapshot(page), before, `${link} changed the tabs`);
    }
}

async function caseHostRestart(app, page) {
    await trial.stopHost();
    await page.getByRole("button", { name: "Reconnect" }).waitFor({ timeout: 30_000 });
    expectFailed(state.task, HOST_STOPPED);
    await sendLink(app, `vera://chat/${state.c1}`);
    await page.locator(".toast").getByText(HOST_STOPPED).waitFor({ timeout: 15_000 });
    await shot(page, "case-host-stopped-link");
    await page.getByRole("button", { name: "Reconnect" }).click();
    await trial.waitForHost();
    await expectChat(page, state.c1);
    expectOpened(state.task);
    await expectSelected(page, state.task);
}

async function caseDraft(page) {
    expectOpened(state.c1);
    await expectChat(page, state.c1);
    const composer = page.locator(".composer-input:visible");
    await composer.fill("Unsent draft text");
    expectOpened(state.task);
    await expectSelected(page, state.task);
    expectOpened(state.c1);
    await expectChat(page, state.c1);
    assert.equal(await page.locator(".composer-input:visible").inputValue(), "Unsent draft text");
}

// The center keeps four tabs. Opening one more must not drop a task body that has not been saved.
async function caseUnsavedTaskPushedOut(page) {
    const others = ["Second trial task", "Third trial task"].map((title) => JSON.parse(arc("task", "new", title, "--json")).shortId);
    expectOpened(state.task);
    await expectSelected(page, state.task);
    await page.locator(".arc-edit-description:visible").click();
    await page.getByRole("textbox", { name: "Task body" }).waitFor({ timeout: 15_000 });
    await page.keyboard.type("half written body");
    const warning = page.getByRole("dialog", { name: "Leave task?" });
    for (const id of [state.c1, state.c2, ...others]) {
        expectOpened(id);
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        if (await warning.count() > 0) break;
    }
    await warning.waitFor({ timeout: 5_000 });
    await shot(page, "case-unsaved-task");
    await warning.getByRole("button", { name: "Keep editing" }).click();
    expectOpened(state.task);
    await expectSelected(page, state.task);
    await page.locator(".arc-document:visible").getByText("half written body").waitFor({ timeout: 15_000 });
}

async function caseWindowClosed(app, page) {
    await page.close();
    await until("the window to close", async () => app.windows().length === 0, 15_000);
    console.log(`host after window close: ${trial.hostPid() === undefined ? "gone" : `pid ${trial.hostPid()}`}`);
    const result = vera("open", state.task);
    assert.equal(result.status, 1, result.stdout);
    assert.equal(result.stderr, NO_WINDOW);
}

async function caseStartLink(link, check) {
    const { app, page } = await openWindow({ VERA_TEST_START_LINK: link });
    try {
        await check(page);
    } finally {
        await closeApp(app);
    }
}

let failed = false;
try {
    await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
    configureFauxHome(trial.home, provider.address().port);
    const { app, page } = await openWindow();
    await seed(app, page);
    await caseOpenNotYetOpen(page);
    await caseOpenAgain(page);
    await caseHiddenPane(app, page);
    await caseForms(page);
    caseTimingWindowOpen();
    caseUnknownIds();
    caseNoId();
    await caseLinks(app, page);
    await caseMalformedLinks(app, page);
    await caseHostRestart(app, page);
    await caseDraft(page);
    await caseOpenOverSheets(app, page);
    await caseUnsavedTaskPushedOut(page);
    await caseWindowClosed(app, page);
    await closeApp(app);
    await caseStartLink(`vera://task/${state.task}`, async (startPage) => {
        await expectSelected(startPage, state.task);
        assert.equal((await tabSnapshot(startPage)).selected.filter((label) => label.includes(state.task)).length, 1);
    });
    await caseStartLink(`vera://note/${state.n2}`, async (startPage) => {
        await expectNote(startPage, NOTE_TWO);
        await shot(startPage, "case9-note-start-link");
    });
    console.log("open-items trial passed");
} catch (error) {
    failed = true;
    console.error(error);
} finally {
    provider.close();
    await trial.cleanup();
}
if (failed) process.exitCode = 1;
