// Enter in confirmations that sit in a page rather than a sheet over a chat: a project's folder
// removal, the Arc epic confirmation, the unsaved Arc task warning, Free Up Space and the Full access offer.
// Each confirmation that acts must be focused on open, survive Escape or Cancel, and act on one Enter.
// Each one that must not act holds focus on its safe button.

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, utimesSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:http";
import { basename, join } from "node:path";

import { configureFauxHome, streamChunk, until } from "./faux-home.mjs";
import { MODIFIER, press, startTrial } from "./trial.mjs";

const LONG_TIMEOUT = 45_000;
const provider = createServer((request, response) => {
    if (request.method === "GET" && request.url.endsWith("/models")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: [{ id: "crow-0" }] }));
        return;
    }
    let raw = "";
    request.on("data", (part) => { raw += part; });
    request.on("end", () => {
        const body = JSON.parse(raw);
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(streamChunk(body.model, { content: "The project is ready." }));
        response.write(`data: ${JSON.stringify({ id: "reply", object: "chat.completion.chunk", model: body.model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n\n`);
        response.end("data: [DONE]\n\n");
    });
});

const trial = startTrial();
let failed = false;
let page;
let hostPid;

// The Arc store is reached the way a person would from a terminal, against the trial home.
function arc(...args) {
    return execFileSync("bun", [join(trial.root, "clients", "cli", "main.ts"), "arc", ...args], {
        // Same dev instance as the app, or the CLI refuses to attach to the trial host.
        env: { ...process.env, VERA_HOME: trial.home, VERA_DEV_INSTANCE: `${basename(trial.root)} e2e` },
        encoding: "utf8",
    }).trim();
}

const focusOwner = () => page.evaluate(() => {
    const element = document.activeElement;
    return element === null ? "nothing" : `${element.tagName.toLowerCase()} "${element.textContent?.trim().slice(0, 40)}" (${element.getAttribute("aria-label") ?? element.className})`;
});
const settle = () => page.waitForTimeout(500);
const report = (label, text) => console.log(`sheet enter pages e2e: ${label}: ${text}`);

try {
    await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
    configureFauxHome(trial.home, provider.address().port);
    const configPath = join(trial.home, "config.json");
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    config.experimental = { ...config.experimental, projects: true };
    writeFileSync(configPath, JSON.stringify(config, null, 2));
    const app = await trial.launch();
    page = await app.firstWindow();
    await page.waitForSelector('.app[data-sessions="0"]', { timeout: LONG_TIMEOUT });
    hostPid = await trial.waitForHost();

    // Remove folder in a project's Context tab.
    const folder = join(trial.trialRoot, "crow-yard");
    mkdirSync(folder, { recursive: true });
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, folder);
    await page.locator('.nav-row[data-page="projects"]').click();
    await page.locator(".project-new-button").click();
    await page.locator('input[placeholder="Project title"]').fill("Crow chart");
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await page.waitForSelector('main[data-page="session"]', { timeout: LONG_TIMEOUT });
    await page.locator('.nav-row[data-page="projects"]').click();
    const projectRow = page.locator(".project-row[data-project]");
    await projectRow.waitFor({ timeout: LONG_TIMEOUT });
    const projectId = await projectRow.getAttribute("data-project");
    await projectRow.click();
    await page.locator('[data-project-tab="context"]').click();
    // The Context tab is its own web contents, so it is read and keyed through the main process.
    const panelRun = (source) => app.evaluate(async ({ webContents }, code) => {
        const panel = webContents.getAllWebContents().find((contents) => contents.getURL().includes("/dist/panel/"));
        if (panel === undefined) throw new Error("The project panel view is not open.");
        return await panel.executeJavaScript(code);
    }, source);
    const panelEnter = () => app.evaluate(async ({ webContents }) => {
        const panel = webContents.getAllWebContents().find((contents) => contents.getURL().includes("/dist/panel/"));
        for (const type of ["keyDown", "char", "keyUp"]) panel.sendInputEvent({ type, keyCode: type === "char" ? "\r" : "Enter" });
    });
    const panelEscape = () => app.evaluate(async ({ webContents }) => {
        const panel = webContents.getAllWebContents().find((contents) => contents.getURL().includes("/dist/panel/"));
        for (const type of ["keyDown", "keyUp"]) panel.sendInputEvent({ type, keyCode: "Escape" });
    });
    const panelUntil = (label, source) => until(label, () => panelRun(source).catch(() => false), 30_000);
    const panelFocus = () => panelRun(`(() => { const e = document.activeElement; return e ? e.tagName.toLowerCase() + ' "' + e.textContent.trim().slice(0, 30) + '" ' + e.className : "nothing"; })()`);
    const clickInPanel = (selector) => panelRun(`document.querySelector(${JSON.stringify(selector)}).click()`);
    const folderCount = () => panelRun(`document.querySelectorAll(".project-folder").length`);
    const removeDialogOpen = () => panelRun(`document.querySelector(".project-folder-confirm") !== null`);

    await panelUntil("the Add folder button", `[...document.querySelectorAll('[data-context-section="folders"] button')].some((b) => b.textContent === "Add folder")`);
    await panelRun(`[...document.querySelectorAll('[data-context-section="folders"] button')].find((b) => b.textContent === "Add folder").click()`);
    await panelUntil("the added folder", `document.querySelectorAll(".project-folder").length === 1`);
    const projectRecord = join(trial.home, "extension-data", "vera.projects", "projects", projectId, "project.json");
    const recordHolds = () => readFileSync(projectRecord, "utf8").includes("crow-yard");
    report("folder", `added, project record lists it: ${recordHolds()}`);
    const openRemove = async () => {
        await clickInPanel(".project-folder-remove");
        await panelUntil("the remove confirmation", `document.querySelector(".project-folder-confirm") !== null`);
        await settle();
    };
    await openRemove();
    report("folder", `focus on open is ${await panelFocus()}`);
    await panelEscape();
    await settle();
    report("folder", `after Escape the confirmation is ${await removeDialogOpen() ? "still open" : "closed"}, folders: ${await folderCount()}`);
    if (await removeDialogOpen()) {
        await clickInPanel(".project-folder-confirm .ghost-btn:not(.project-folder-confirm-remove)");
        await panelUntil("Cancel to close the confirmation", `document.querySelector(".project-folder-confirm") === null`);
    }
    await panelEnter();
    await settle();
    if (await folderCount() !== 1 || !recordHolds()) throw new Error("Escape or Cancel, then Enter, removed the folder");
    await openRemove();
    await panelEnter();
    await panelUntil("the folder to leave the list", `document.querySelectorAll(".project-folder").length === 0`);
    if (recordHolds()) throw new Error("The project record still lists the folder after Enter");
    report("folder", "Cancel kept it, one Enter removed it from the list and the project record");

    // Arc epic confirmations. The desktop Arc page lists epics in a catalog table with no
    // Complete, Reopen or Archive confirmation; ProjectEpics, which owns them, is not mounted here.
    arc("project", "new", "Crow voyage");
    arc("epic", "new", "Find the treasure", "--project", "Crow voyage");
    arc("task", "new", "Count doubloons", "--project", "Crow voyage", "--epic", "Find the treasure");
    await page.locator('button.nav-row[data-page="arc"]').click();
    const arcTabs = page.getByRole("navigation", { name: "Arc" });
    await arcTabs.getByRole("button", { name: "Projects" }).click();
    await page.getByRole("heading", { name: "Projects", exact: true }).waitFor();
    await page.getByText("Find the treasure").first().waitFor({ timeout: 20_000 });
    const epicActions = await page.locator('[data-arc-epic-action], [role="alertdialog"]').count();
    report("epic", `Arc projects page shows the epic and ${epicActions} epic confirmation controls (0 means unreachable on desktop)`);
    await page.getByText("Find the treasure").first().click();
    await page.getByRole("heading", { name: "Find the treasure" }).waitFor({ timeout: 20_000 });
    const epicPageActions = await page.getByRole("button").evaluateAll((nodes) => nodes.map((node) => node.textContent.trim()).filter((text) => /^(Complete|Reopen|Archive|Unarchive)$/.test(text)));
    report("epic", `epic page buttons that change status: ${epicPageActions.join(", ")}; confirmation dialogs: ${await page.locator('[role="alertdialog"]').count()}`);

    // The unsaved Arc task warning: Keep editing has focus, so Enter keeps the draft.
    await arcTabs.getByRole("button", { name: "Tasks" }).click();
    await page.getByText("Count doubloons").first().click();
    const taskPage = page.locator("main.arc-page").last();
    await taskPage.getByRole("button", { name: "Edit description" }).click();
    await until("the editor to take focus", async () => (await focusOwner()).includes("Task body"));
    await page.keyboard.type("Doubloons counted twice");
    await settle();
    const draftWarning = page.locator('[data-overlay="arc-dirty-draft"]');
    const closeTaskTab = () => page.getByRole("button", { name: /^Close .*mbp\/1$/ }).click();
    await closeTaskTab();
    await draftWarning.waitFor({ timeout: 10_000 });
    const warningOpen = await focusOwner();
    report("draft warning", `focus on open is ${warningOpen}`);
    if (!warningOpen.startsWith('button "Keep editing"')) throw new Error(`Expected focus on Keep editing, found ${warningOpen}`);
    await page.keyboard.press("Enter");
    await draftWarning.waitFor({ state: "detached", timeout: 10_000 });
    await settle();
    const bodyText = await page.locator('[aria-label="Task body"]').innerText();
    if (!bodyText.includes("Doubloons counted twice")) throw new Error("Enter on the draft warning lost the typed text");
    if (/Doubloons counted twice/.test(arc("task", "show", "mbp-1"))) throw new Error("Enter on the draft warning saved the draft");
    report("draft warning", "Enter kept the editor open with the typed text, nothing saved to the task");
    await closeTaskTab();
    await draftWarning.waitFor({ timeout: 10_000 });
    await page.getByRole("button", { name: "Discard changes" }).click();
    await draftWarning.waitFor({ state: "detached", timeout: 10_000 });

    // Free Up Space: Cancel has focus, so Enter closes the dialog and removes nothing.
    const oldLog = join(trial.home, "runtime", "logs", "crow-old.log");
    mkdirSync(join(trial.home, "runtime", "logs"), { recursive: true });
    writeFileSync(oldLog, "old crow log\n");
    const longAgo = new Date(Date.now() - 400 * 24 * 3600 * 1000);
    utimesSync(oldLog, longAgo, longAgo);
    await press(app, ",", [MODIFIER]);
    const railSearch = page.locator(".settings-rail").getByLabel("Search settings");
    await railSearch.click();
    await railSearch.fill("Storage");
    await railSearch.press("ArrowDown");
    await railSearch.press("Enter");
    await page.locator(".settings-col").getByRole("button", { name: "Manage", exact: true }).click();
    const storage = page.locator('[data-overlay="storage"]');
    await storage.waitFor({ timeout: 20_000 });
    const freeUp = page.locator('[data-overlay="storage-cleanup"]');
    const logsRow = storage.locator(".storage-row").filter({ hasText: "Logs" });
    await logsRow.getByRole("button", { name: "Free up space…" }).click();
    await freeUp.waitFor({ timeout: 10_000 });
    await freeUp.locator(".storage-confirm").waitFor();
    await until("the preview to count the old log", async () => (await freeUp.getByRole("button", { name: /^Delete [1-9]/ }).count()) === 1);
    await settle();
    const freeUpOpen = await focusOwner();
    report("free up space", `focus on open is ${freeUpOpen}`);
    if (!freeUpOpen.startsWith('button "Cancel"')) throw new Error(`Expected focus on Cancel, found ${freeUpOpen}`);
    await page.keyboard.press("Enter");
    await freeUp.waitFor({ state: "detached", timeout: 10_000 });
    await settle();
    if (!existsSync(oldLog)) throw new Error("Enter in Free Up Space removed the old log");
    report("free up space", "Enter on Cancel closed the dialog without the box ticked; the old log is still on disk");
    await page.keyboard.press("Escape");
    await storage.waitFor({ state: "detached", timeout: 10_000 });

    // The Full access offer: Cancel has focus, so Enter leaves the switch off.
    await railSearch.click();
    await railSearch.fill("Approvals");
    await railSearch.press("ArrowDown");
    await railSearch.press("Enter");
    const fullAccess = page.getByRole("switch", { name: "Offer Full access" });
    await fullAccess.waitFor({ timeout: 20_000 });
    await fullAccess.click();
    const offer = page.getByRole("alertdialog", { name: "Offer Full access" });
    await offer.waitFor({ timeout: 10_000 });
    await settle();
    const offerOpen = await focusOwner();
    report("full access", `focus on open is ${offerOpen}`);
    if (!offerOpen.startsWith('button "Cancel"')) throw new Error(`Expected focus on Cancel, found ${offerOpen}`);
    await page.keyboard.press("Enter");
    await offer.waitFor({ state: "detached", timeout: 10_000 });
    if (await fullAccess.getAttribute("aria-checked") !== "false") throw new Error("Enter on the Full access offer turned the switch on");
    report("full access", "Enter on Cancel closed the offer and the switch is still off");
    console.log("sheet enter pages e2e passed");
} catch (error) {
    failed = true;
    console.error(error);
    if (page !== undefined) console.error("Page text:", await page.locator(".app").first().innerText().catch(() => "unreadable"));
} finally {
    await trial.cleanup();
    provider.closeAllConnections();
    await new Promise((resolve) => provider.close(resolve));
    if (hostPid !== undefined) {
        try {
            process.kill(hostPid, 0);
            console.error(`Trial host ${hostPid} is still running`);
            failed = true;
        } catch (error) {
            if (error.code !== "ESRCH") throw error;
            console.log(`sheet enter pages e2e: trial host ${hostPid} exited`);
        }
    }
}
process.exit(failed ? 1 : 0);
