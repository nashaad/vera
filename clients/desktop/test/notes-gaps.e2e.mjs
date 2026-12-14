import assert from "node:assert/strict";
import { closeApp, startTrial } from "./trial.mjs";
import { configureFauxHome } from "./faux-home.mjs";

const trial = startTrial();

async function notesWindow(app, open) {
    const page = await app.firstWindow();
    await page.waitForSelector('.app[data-sessions="0"]', { timeout: 45_000 });
    await trial.waitForHost();
    const entry = page.locator('[data-extension-page="/x/vera.notes/notes"]');
    await entry.waitFor({ timeout: 45_000 });
    if (open) await entry.click();
    const notes = page.frameLocator('iframe.browser-frame[title="Notes"]:visible').first();
    const editor = notes.frameLocator("iframe.notes-tab-editor").locator('.cm-content[contenteditable="true"]');
    return { page, entry, notes, editor };
}

async function openRowMenu(notes, row, label) {
    await row.click({ button: "right" });
    await notes.getByRole("menuitem", { name: label, exact: true }).click();
}

async function treeRow(notes, title) {
    return notes.locator(".notes-tree-item").filter({ hasText: title }).first();
}

async function fillDialog(notes, value) {
    const dialog = notes.locator(".notes-name-dialog:not(.notes-settings)");
    await dialog.waitFor();
    await dialog.locator("input").fill(value);
    await dialog.getByRole("button", { name: "Save" }).click();
}

async function nameDraft(notes, title) {
    const input = notes.locator(".notes-title");
    await input.fill(title);
    await input.press("Enter");
}

async function dragRow(view, sourceKey, targetKey) {
    return view.notes.locator("body").evaluate((body, keys) => {
        const document = body.ownerDocument;
        const source = document.querySelector(`.notes-tree-item[data-key="${keys.source}"]`);
        const target = document.querySelector(`.notes-tree-item[data-key="${keys.target}"]`);
        if (!source || !target) throw new Error("drag rows not found");
        const transfer = new DataTransfer();
        source.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: transfer }));
        target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: transfer }));
        let dropSeen = false;
        target.addEventListener("drop", () => { dropSeen = true; }, { once: true });
        target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }));
        return { sourceFound: !!source, targetFound: !!target, dropSeen, types: [...transfer.types] };
    }, { source: sourceKey, target: targetKey });
}

async function waitForAttribute(locator, name, expected) {
    for (let attempt = 0; attempt < 200; attempt += 1) {
        if (await locator.getAttribute(name) === expected) return;
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error(`${name} never became ${expected}`);
}

async function waitForText(notes, title) {
    await notes.locator(".notes-page").waitFor();
    const row = await treeRow(notes, title);
    await row.waitFor({ timeout: 30_000 });
}

let app = await trial.launch();
try {
    let view = await notesWindow(app, true);
    await view.notes.locator(".notes-page").waitFor({ timeout: 30_000 });

    const rootRow = view.notes.locator('.notes-tree-item[data-key=""]').first();
    await openRowMenu(view.notes, rootRow, "New folder");
    await fillDialog(view.notes, "Projects");
    await view.notes.getByRole("heading", { name: "Projects", exact: true }).first().waitFor();

    const projects = await treeRow(view.notes, "Projects");
    await openRowMenu(view.notes, projects, "New note");
    await view.editor.waitFor({ timeout: 30_000 });
    await view.editor.click();
    await view.editor.pressSequentially("Harbor body");
    await nameDraft(view.notes, "Harbor log");
    await waitForText(view.notes, "Harbor log");
    const harbor = await treeRow(view.notes, "Harbor log");
    const harborId = await harbor.getAttribute("data-key");
    assert.ok(harborId);

    await openRowMenu(view.notes, projects, "New note");
    await view.editor.waitFor({ timeout: 30_000 });
    await view.editor.click();
    await view.editor.pressSequentially("Drift body");
    await nameDraft(view.notes, "Drift log");
    await waitForText(view.notes, "Drift log");
    const drift = await treeRow(view.notes, "Drift log");
    const driftId = await drift.getAttribute("data-key");
    assert.ok(driftId);

    await openRowMenu(view.notes, rootRow, "New note");
    await view.editor.waitFor({ timeout: 30_000 });
    await view.editor.click();
    await view.editor.pressSequentially("Root body");
    await nameDraft(view.notes, "Root log");
    await waitForText(view.notes, "Root log");
    const rootNote = await treeRow(view.notes, "Root log");
    const rootId = await rootNote.getAttribute("data-key");
    assert.ok(rootId);

    // The chord creates the next note in the folder that owns the focused row.
    await projects.click();
    await view.page.keyboard.press(process.platform === "darwin" ? "Meta+Shift+N" : "Control+Shift+N");
    await view.editor.waitFor({ timeout: 30_000 });
    await view.editor.click();
    await view.editor.pressSequentially("Third body");
    await nameDraft(view.notes, "Third note");
    await waitForText(view.notes, "Third note");

    await openRowMenu(view.notes, projects, "New folder");
    await fillDialog(view.notes, "Archive");
    await view.notes.getByRole("heading", { name: "Archive", exact: true }).first().waitFor();
    const archive = await treeRow(view.notes, "Archive");

    await drift.focus();
    await drift.press("F2");
    const rename = view.notes.locator(".notes-rename");
    await rename.fill("Drift log renamed");
    await rename.press("Enter");
    await waitForText(view.notes, "Drift log renamed");
    const renamedDrift = await treeRow(view.notes, "Drift log renamed");

    await view.notes.getByRole("button", { name: "Recent", exact: true }).click();
    await view.notes.locator(".notes-home-row").filter({ hasText: "Drift log renamed" }).waitFor({ timeout: 30_000 });

    await openRowMenu(view.notes, await treeRow(view.notes, "Third note"), "Delete");
    const confirm = view.notes.locator(".notes-name-dialog:not(.notes-settings)");
    await confirm.waitFor();
    await confirm.getByRole("button", { name: "Delete" }).click();
    await view.notes.locator(".notes-home-row").filter({ hasText: "Third note" }).waitFor({ state: "detached", timeout: 30_000 });

    const harborForPin = await treeRow(view.notes, "Harbor log");
    await harborForPin.click({ button: "right" });
    await view.notes.getByRole("menuitem", { name: /^Pin/ }).click();
    const pinnedHarbor = await treeRow(view.notes, "Harbor log");
    await pinnedHarbor.click({ button: "right" });
    await view.notes.getByRole("menuitem", { name: /^Unpin/ }).waitFor({ timeout: 30_000 });
    await view.page.keyboard.press("Escape");

    const harborTabRow = await treeRow(view.notes, "Harbor log");
    await openRowMenu(view.notes, harborTabRow, "Open in new tab");
    await view.notes.getByRole("tab", { name: "Harbor log" }).waitFor({ timeout: 30_000 });

    await view.notes.locator("body").evaluate(body => {
        const frameWindow = body.ownerDocument.defaultView;
        if (frameWindow.__veraOriginalFetch) return;
        frameWindow.__veraOriginalFetch = frameWindow.fetch;
        frameWindow.__veraFailMove = true;
        frameWindow.fetch = (input, init = {}) => {
            const text = typeof init.body === "string" ? init.body : "";
            if (frameWindow.__veraFailMove && text.includes('"moveNote"')) {
                return Promise.resolve(new Response(JSON.stringify({ error: "move failed" }), {
                    status: 500,
                    headers: { "content-type": "application/json" },
                }));
            }
            return frameWindow.__veraOriginalFetch(input, init);
        };
    });
    const archiveKey = await archive.getAttribute("data-key");
    await dragRow(view, driftId, archiveKey);
    const dragError = view.notes.locator(".notes-error:visible");
    await dragError.waitFor({ timeout: 30_000 });
    await dragError.filter({ hasText: "move failed" }).waitFor({ timeout: 30_000 });
    await view.notes.locator("body").evaluate(body => {
        body.ownerDocument.defaultView.__veraFailMove = false;
    });

    // The next drop clears the earlier failure as soon as it starts.
    await dragRow(view, rootId, archiveKey);
    await view.notes.locator(".notes-error").waitFor({ state: "hidden", timeout: 30_000 });
    await dragRow(view, rootId, "");
    await waitForText(view.notes, "Root log");

    await openRowMenu(view.notes, renamedDrift, "Open in new tab");
    await view.notes.getByRole("tab", { name: "Drift log renamed" }).waitFor();
    const rootTabRow = await treeRow(view.notes, "Root log");
    await openRowMenu(view.notes, rootTabRow, "Open in new tab");
    await view.notes.getByRole("tab", { name: "Root log" }).waitFor();
    const toggleProjects = view.notes.getByRole("button", { name: "Toggle Projects" });
    await toggleProjects.click();
    await waitForAttribute(toggleProjects, "aria-expanded", "false");
    await renamedDrift.waitFor({ state: "detached" });

    await view.notes.getByRole("tab", { name: "Harbor log" }).click();
    await renamedDrift.waitFor();

    await view.notes.getByRole("tab", { name: "Root log" }).click();
    await toggleProjects.click();
    await waitForAttribute(toggleProjects, "aria-expanded", "false");

    // Opening a note from search reveals it inside the collapsed folder.
    await view.notes.getByRole("button", { name: "Search notes" }).click();
    await view.page.getByRole("textbox", { name: "Command palette" }).fill("Harbor log");
    await view.page.getByRole("option").filter({ hasText: "Harbor log" }).first().click({ timeout: 30_000 });
    await (await treeRow(view.notes, "Harbor log")).waitFor({ timeout: 30_000 });
    await waitForAttribute(view.notes.getByRole("button", { name: "Toggle Projects" }), "aria-expanded", "true");
    await view.notes.getByRole("tab", { name: "Root log" }).click();
    await toggleProjects.click();
    await waitForAttribute(toggleProjects, "aria-expanded", "false");

    await closeApp(app);

    app = await trial.launch();
    view = await notesWindow(app, false);
    await view.notes.locator(".notes-page").waitFor({ timeout: 30_000 });
    const tabs = view.notes.getByRole("tab");
    await tabs.filter({ hasText: "Harbor log" }).waitFor({ timeout: 30_000 });
    await tabs.filter({ hasText: "Drift log renamed" }).waitFor();
    await tabs.filter({ hasText: "Root log" }).waitFor();
    await tabs.filter({ hasText: "Root log" }).getAttribute("aria-selected").then(value => assert.equal(value, "true"));
    await waitForAttribute(view.notes.getByRole("button", { name: "Toggle Projects" }), "aria-expanded", "false");
    await (await treeRow(view.notes, "Harbor log")).waitFor({ state: "detached" });
    await view.editor.waitFor({ timeout: 30_000 });
    await view.editor.getByText("Root body").waitFor({ timeout: 30_000 });
} finally {
    await closeApp(app);
}

console.log("notes-gaps.e2e passed");
