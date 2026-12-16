// Notes wiki links in a real window: follow, backlinks, title autocomplete, missing targets, same-title chooser and rename rewrites.
// Needs bun run pack:release, and the editor page: (cd dev/notes-preview && bun build-preview.ts). Run with: node clients/desktop/test/notes-links.e2e.mjs
import assert from "node:assert/strict";
import { closeApp, startTrial } from "./trial.mjs";

const trial = startTrial();

async function notesWindow(app) {
    const page = await app.firstWindow();
    await page.waitForSelector('.app[data-sessions="0"]', { timeout: 45_000 });
    await trial.waitForHost();
    const entry = page.locator('[data-extension-page="/x/vera.notes/notes"]');
    await entry.waitFor({ timeout: 45_000 });
    await entry.click();
    const notes = page.frameLocator('iframe.browser-frame[title="Notes"]:visible').first();
    await notes.locator(".notes-page").waitFor({ timeout: 30_000 });
    return { page, notes, body: notes.frameLocator("iframe.notes-tab-editor:visible") };
}

// Creates a note under the root folder, types its body, and waits until it appears in the tree.
async function createNote(view, title, body) {
    const root = view.notes.locator('.notes-tree-item[data-key=""]').first();
    await root.click({ button: "right" });
    await view.notes.getByRole("menuitem", { name: "New note", exact: true }).click();
    const name = view.notes.locator(".notes-title");
    // The previous note's title field stays up until the new note mounts, and filling it would rename that note.
    await view.notes.getByRole("tab", { name: "Untitled note" }).waitFor({ timeout: 30_000 });
    await name.fill(title);
    await name.press("Enter");
    await view.notes.locator(".notes-tree-item").filter({ hasText: title }).first().waitFor({ timeout: 30_000 });
    const editor = view.body.locator('.cm-content[contenteditable="true"]');
    await editor.waitFor({ timeout: 30_000 });
    await editor.click();
    await view.page.keyboard.insertText(body);
}

async function waitForText(locator, text, timeout = 15_000) {
    await locator.filter({ hasText: text }).first().waitFor({ timeout });
}

// A real pointer press on a link's rendered label.
async function clickLink(body, text, options = {}) {
    await body.locator(".cm-content .cm-md-wiki", { hasText: text }).first().click(options);
}

const app = await trial.launch();
try {
    const view = await notesWindow(app);
    await createNote(view, "Lantern Target", "Target body");
    await createNote(view, "Lantern Source", "See [[Lantern Target]]\n\nOther line");

    // The cursor sits on line 3, so the link on line 1 shows its label and a click follows it.
    await waitForText(view.body.locator(".cm-line"), /^See Lantern Target$/);
    await clickLink(view.body, "Lantern Target");
    await view.notes.getByRole("tab", { name: "Lantern Target" }).waitFor({ timeout: 15_000 });
    await waitForText(view.body.locator(".cm-content"), "Target body");
    assert.equal(await view.notes.getByRole("tab", { name: "Lantern Source" }).count(), 0);

    // The target shows one linking note, and a click on that row opens the source note.
    const toggle = view.notes.locator(".notes-backlinks-toggle");
    await waitForText(toggle, "Linked from 1");
    await toggle.click();
    await view.notes.locator(".notes-backlink-title").filter({ hasText: "Lantern Source" }).first().click();
    await view.notes.getByRole("tab", { name: "Lantern Source" }).waitFor({ timeout: 15_000 });

    // Cmd-click keeps the current tab and opens the target in a new one.
    await clickLink(view.body, "Lantern Target", { modifiers: [process.platform === "darwin" ? "Meta" : "Control"] });
    await view.notes.getByRole("tab", { name: "Lantern Target" }).waitFor({ timeout: 15_000 });
    assert.equal(await view.notes.getByRole("tab", { name: "Lantern Source" }).count(), 1);
    await view.notes.getByRole("tab", { name: "Lantern Source" }).click();
    await waitForText(view.body.locator(".cm-content"), "Other line");

    // Typing an opening bracket pair offers titles that start with the typed text.
    await view.body.locator(".cm-content").evaluate(el => el.focus());
    await view.page.keyboard.press(`${process.platform === "darwin" ? "Meta" : "Control"}+ArrowDown`);
    await view.page.keyboard.insertText("\n[[Lantern T");
    const option = view.body.locator(".cm-tooltip-autocomplete li", { hasText: "Lantern Target" }).first();
    await option.waitFor({ timeout: 15_000 });
    // The list refuses a key press in the first moments after it opens.
    await new Promise(resolve => setTimeout(resolve, 200));
    await view.page.keyboard.press("Enter");
    await waitForText(view.body.locator(".cm-content"), "[[Lantern Target]]");

    // A missing title shows a short message and creates nothing.
    await view.page.keyboard.insertText("\n[[Nowhere Note]]");
    await view.page.keyboard.press("ArrowUp");
    await clickLink(view.body, "Nowhere Note");
    await view.body.getByText("No note has that title.").waitFor({ timeout: 15_000 });
    assert.equal(await view.notes.locator(".notes-tree-item").filter({ hasText: "Nowhere Note" }).count(), 0);

    // The missing link is styled apart from a valid one, and its message clears by itself.
    await view.body.locator(".cm-content .cm-md-wiki-missing", { hasText: "Nowhere Note" }).waitFor({ timeout: 15_000 });
    assert.equal(await view.body.locator(".cm-content .cm-md-wiki-missing", { hasText: "Lantern Target" }).count(), 0);
    await view.body.getByText("No note has that title.").waitFor({ state: "detached", timeout: 15_000 });

    // The autocomplete list uses the interface font.
    await view.page.keyboard.insertText("\n[[Lantern T");
    await view.body.locator(".cm-tooltip-autocomplete li").first().waitFor({ timeout: 15_000 });
    const family = await view.body.locator(".cm-tooltip-autocomplete ul").evaluate(el => getComputedStyle(el).fontFamily);
    assert.ok(!/mono/i.test(family), family);
    await view.page.keyboard.press("Escape");

    // Backlinks count notes, not links, and the open list leaves the editor a usable height.
    await view.notes.getByRole("tab", { name: "Lantern Target" }).click();
    const counted = view.notes.locator(".notes-backlinks-toggle");
    await waitForText(counted, "Linked from 1");
    await counted.click();
    await view.notes.locator(".notes-backlink").first().waitFor({ timeout: 15_000 });
    assert.equal(await view.notes.locator(".notes-backlink").count(), 1);
    const frameHeight = await view.notes.locator("iframe.notes-tab-editor:visible").evaluate(el => el.getBoundingClientRect().height);
    assert.ok(frameHeight >= 150, `editor height ${frameHeight}`);

    // Renaming the target rewrites the links in the linking note, and the rewritten link still follows.
    const title = view.notes.locator(".notes-title");
    await title.fill("Beacon Target");
    await title.press("Enter");
    await view.notes.locator(".notes-tree-item").filter({ hasText: "Beacon Target" }).first().waitFor({ timeout: 30_000 });
    await view.notes.getByRole("tab", { name: "Lantern Source" }).click();
    await view.body.locator(".cm-content .cm-md-wiki", { hasText: "Beacon Target" }).first().waitFor({ timeout: 15_000 });
    assert.equal(await view.body.locator(".cm-content .cm-md-wiki", { hasText: "Lantern Target" }).count(), 0);
    await view.body.locator(".cm-content").evaluate(el => el.focus());
    await view.page.keyboard.press(`${process.platform === "darwin" ? "Meta" : "Control"}+ArrowDown`);
    await view.page.keyboard.insertText("\nend");
    await clickLink(view.body, "Beacon Target");
    await view.notes.getByRole("tab", { name: "Beacon Target" }).waitFor({ timeout: 15_000 });
    await waitForText(view.body.locator(".cm-content"), "Target body");

    // Two notes with one title ask which one the link means.
    await createNote(view, "Twin", "first twin");
    await createNote(view, "Twin", "second twin");
    await createNote(view, "Twin Link", "[[Twin]]\n\nend");
    await view.page.keyboard.press("ArrowUp");
    await clickLink(view.body, "Twin");
    const choices = view.body.locator(".link-choices button");
    await choices.first().waitFor({ timeout: 15_000 });
    assert.equal(await choices.count(), 2);
    await choices.first().click();
    await waitForText(view.body.locator(".cm-content"), "twin");

    console.log("notes-links.e2e passed");
} finally {
    await closeApp(app);
    await trial.cleanup();
}
