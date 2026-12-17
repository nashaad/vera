import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { closeApp, startTrial } from "./trial.mjs";

// A 1x1 PNG keeps the clipboard payload small. The resize path is covered by the notes image test.
const PNG_1X1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const trial = startTrial();
const REFERENCE = /arc-image:([0-9a-f]{64}\.(?:png|jpg|webp|gif))\)/;

async function waitFor(check, label, timeoutMs = 30_000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const value = await check();
        if (value) return value;
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
        await new Promise(resolve => setTimeout(resolve, 200));
    }
}

// Writes the system clipboard, then pastes through Chromium as the Edit menu does.
async function pasteImage(app, base64) {
    await app.evaluate(({ BrowserWindow, clipboard, nativeImage }, base64) => {
        clipboard.writeImage(nativeImage.createFromBuffer(Buffer.from(base64, "base64")));
        BrowserWindow.getAllWindows()[0].webContents.paste();
    }, base64);
}

// The editor hides a stored reference behind its preview, so the text is read from the editor's own state.
const editorText = (field) => field.evaluate(el => el.cmTile.root.view.state.doc.toString());

// Pastes into a labelled description, waits for its stored reference, and returns the stored file name.
async function pasteDescription(app, field, label) {
    await field.click();
    await pasteImage(app, PNG_1X1);
    await waitFor(async () => (await editorText(field)).includes("(arc-image:"), `image reference in ${label}`, 15_000);
    const match = (await editorText(field)).match(REFERENCE);
    assert.ok(match, `${label} must hold an arc-image reference`);
    return match[1];
}

// Every item and type on the macOS pasteboard, so the person running the test keeps their clipboard.
const PASTEBOARD_SCRIPT = `
ObjC.import("AppKit");
function run([mode, path]) {
    const board = $.NSPasteboard.generalPasteboard;
    if (mode === "save") {
        const items = ObjC.unwrap(board.pasteboardItems || $([])).map(item => {
            const entry = $.NSMutableDictionary.dictionary;
            ObjC.unwrap(item.types).forEach(type => {
                const data = item.dataForType(type);
                if (!data.isNil()) entry.setObjectForKey(data, type);
            });
            return entry;
        });
        $(items).writeToFileAtomically(path, true);
    } else {
        const items = ObjC.unwrap($.NSArray.arrayWithContentsOfFile(path)).map(entry => {
            const item = $.NSPasteboardItem.alloc.init;
            ObjC.unwrap(entry.allKeys).forEach(type => item.setDataForType(entry.objectForKey(type), type));
            return item;
        });
        board.clearContents;
        board.writeObjects($(items));
    }
}`;

function keepClipboard(path) {
    if (process.platform !== "darwin") return () => {};
    const run = mode => execFileSync("osascript", ["-l", "JavaScript", "-e", PASTEBOARD_SCRIPT, mode, path]);
    run("save");
    return () => run("restore");
}

let app = await trial.launch();
const restoreClipboard = keepClipboard(join(trial.trialRoot, "clipboard.plist"));
try {
    const page = await app.firstWindow();
    await page.waitForSelector('.app[data-sessions="0"]', { timeout: 45_000 });
    await trial.waitForHost();
    await page.locator('[data-page="arcTasks"]').click();
    await page.getByRole("button", { name: "New task", exact: true }).first().click();
    const form = page.locator('form[aria-label="New task"]');
    await form.getByLabel("Task title").fill("Image task");
    const body = form.getByLabel("Task body");
    const reference = await pasteDescription(app, body, "the task body");
    assert.ok(existsSync(join(trial.home, "runtime", "arc-images", reference)), "stored task image missing");

    const image = form.locator("canvas.arc-image:not([hidden])");
    await image.waitFor({ timeout: 15_000 });
    const decoded = await waitFor(() => image.evaluate(el => (el.width > 0 ? el.width : undefined)), "editor image decoded");
    assert.ok(decoded > 0);
    const maxWidth = await image.evaluate(el => getComputedStyle(el).maxWidth);
    assert.equal(maxWidth, "100%");

    await form.getByRole("button", { name: "Create task", exact: true }).click();
    await form.waitFor({ state: "detached", timeout: 15_000 });

    // Project and epic descriptions share the same paste path as tasks.
    await page.locator('[data-page="arcProjects"]').click();
    await page.locator(".arc-heading .actions").getByRole("button", { name: "New project", exact: true }).click();
    const projectForm = page.locator('form[aria-label="New project"]');
    await projectForm.getByLabel("Name", { exact: true }).fill("Image project");
    const projectSummary = projectForm.getByLabel("Project summary");
    await pasteDescription(app, projectSummary, "the project summary");
    await projectForm.getByRole("button", { name: "Create project" }).click();
    await page.getByRole("heading", { name: "Image project", exact: true }).waitFor({ timeout: 15_000 });
    await waitFor(() => page.locator(".arc-catalog-summary canvas.arc-image:not([hidden])").count().then(count => count > 0), "project summary image", 15_000);

    await page.locator(".arc-heading .actions").getByRole("button", { name: "New epic", exact: true }).click();
    const epicForm = page.locator('form[aria-label="New epic"]');
    await epicForm.getByLabel("Name", { exact: true }).fill("Image epic");
    await pasteDescription(app, epicForm.getByLabel("Epic summary"), "the epic summary");
    await epicForm.getByRole("button", { name: "Create epic" }).click();
    await page.getByRole("heading", { name: "Image epic", exact: true }).waitFor({ timeout: 15_000 });
    await waitFor(() => page.locator(".arc-epic-document canvas.arc-image:not([hidden])").count().then(count => count > 0), "epic overview image", 15_000);

    await page.getByRole("button", { name: "Edit epic", exact: true }).first().click();
    const editEpic = page.locator('form[aria-label="Edit epic"]');
    await editEpic.getByLabel("Epic summary").waitFor({ timeout: 15_000 });
    const editedReference = await pasteDescription(app, editEpic.getByLabel("Epic summary"), "the edited epic summary");
    assert.ok(existsSync(join(trial.home, "runtime", "arc-images", editedReference)), "stored epic image missing");

    const entries = readdirSync(join(trial.home, "runtime", "arc-images"));
    assert.deepEqual(entries.filter(name => name.endsWith(".tmp")), [], "no temporary files may remain");
    console.log(`arc-image e2e: stored ${entries.length} image(s), previewed at ${decoded}px wide`);
} finally {
    restoreClipboard();
    await closeApp(app);
    await trial.cleanup();
}

console.log("arc-image.e2e passed");
