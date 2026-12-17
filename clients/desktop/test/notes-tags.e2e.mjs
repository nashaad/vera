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
    return { page, notes };
}

// The list must not scroll sideways, and the Remove button must sit inside the list's right edge.
async function assertNoOverflow(list, remove, label) {
    const fits = await list.evaluate(el => el.scrollWidth <= el.clientWidth);
    assert.ok(fits, `${label}: tag list scrolls horizontally`);
    const listBox = await list.boundingBox();
    const removeBox = await remove.boundingBox();
    assert.ok(removeBox.x + removeBox.width <= listBox.x + listBox.width + 0.5, `${label}: Remove button is pushed past the list edge`);
}

const treeRow = (notes, title) => notes.locator(".notes-tree-item").filter({ hasText: title }).first();

let app = await trial.launch();
try {
    const { page, notes } = await notesWindow(app);
    await notes.locator(".notes-page").waitFor({ timeout: 30_000 });
    const rootRow = notes.locator('.notes-tree-item[data-key=""]').first();
    await rootRow.click({ button: "right" });
    await notes.getByRole("menuitem", { name: "New note", exact: true }).click();
    const title = notes.locator(".notes-title");
    await title.fill("Tagged");
    await title.press("Enter");
    await (await treeRow(notes, "Tagged")).waitFor({ timeout: 30_000 });

    await rootRow.click({ button: "right" });
    await notes.getByRole("menuitem", { name: "New note", exact: true }).click();
    await title.fill("Plain");
    await title.press("Enter");
    await (await treeRow(notes, "Plain")).waitFor({ timeout: 30_000 });

    // Row menu: add two tags with Enter, then remove one.
    await (await treeRow(notes, "Tagged")).click({ button: "right" });
    await notes.getByRole("menuitem", { name: "Tags…" }).click();
    const dialog = notes.getByRole("dialog", { name: "Tags for Tagged" });
    await dialog.waitFor({ timeout: 10_000 });
    await dialog.getByLabel("New tag").fill("survey");
    await dialog.getByLabel("New tag").press("Enter");
    await dialog.getByText("#survey", { exact: true }).waitFor({ timeout: 10_000 });
    await dialog.getByLabel("New tag").fill("Survey");
    await dialog.getByLabel("New tag").press("Enter");
    await dialog.getByLabel("New tag").fill("chart");
    await dialog.getByLabel("New tag").press("Enter");
    await dialog.getByText("#chart", { exact: true }).waitFor({ timeout: 10_000 });
    assert.equal(await dialog.locator("li").count(), 2, "a case-only repeat must not add a second tag");
    await dialog.getByRole("button", { name: "Remove tag chart" }).click();
    await dialog.getByText("#chart", { exact: true }).waitFor({ state: "detached", timeout: 10_000 });

    // A leading # is not doubled, and rejected entries explain themselves where the field is.
    const field = dialog.getByLabel("New tag");
    await field.fill("#idea");
    await field.press("Enter");
    await dialog.getByText("#idea", { exact: true }).waitFor({ timeout: 10_000 });
    assert.equal(await dialog.getByText("##idea").count(), 0, "a typed # must not be doubled");
    await dialog.getByRole("button", { name: "Remove tag idea" }).click();
    await dialog.getByText("#idea", { exact: true }).waitFor({ state: "detached", timeout: 10_000 });
    for (const [typed, expected] of [["x".repeat(121), "Tags are at most 120 characters."], ["   ", "Type a tag name."], ["SURVEY", "Already tagged #SURVEY."]]) {
        await field.fill(typed);
        await field.press("Enter");
        const alert = dialog.getByRole("alert");
        await alert.filter({ hasText: expected }).waitFor({ timeout: 10_000 });
        const visible = await alert.evaluate(el => {
            const box = el.getBoundingClientRect();
            const host = el.closest("dialog").getBoundingClientRect();
            return box.top >= host.top && box.bottom <= host.bottom;
        });
        assert.ok(visible, `"${expected}" is outside the dialog's visible area`);
    }
    await field.fill("");

    // A 120-character tag truncates inside the dialog: no horizontal scroll, and Remove stays inside the list.
    const long = "x".repeat(120);
    await dialog.getByLabel("New tag").fill(long);
    await dialog.getByLabel("New tag").press("Enter");
    const longRemove = dialog.getByRole("button", { name: `Remove tag ${long}` });
    await longRemove.waitFor({ timeout: 10_000 });
    await assertNoOverflow(dialog.locator(".notes-tag-list"), longRemove, "dialog");
    await longRemove.click();
    await dialog.getByRole("button", { name: `Remove tag ${long}` }).waitFor({ state: "detached", timeout: 10_000 });
    await dialog.getByRole("button", { name: "Close" }).click();

    // Tags tab lists the note's tags with their counts.
    await notes.getByRole("tab", { name: "Tags" }).click();
    await notes.getByRole("button", { name: "#survey (1)" }).waitFor({ timeout: 10_000 });
    assert.equal(await notes.getByRole("button", { name: /#chart/ }).count(), 0);

    // Clicking a tag opens search for that tag only.
    await notes.getByRole("button", { name: "#survey (1)" }).click();
    const found = page.locator(".search-palette");
    await page.getByRole("button", { name: "Remove tag survey" }).waitFor({ timeout: 10_000 });
    await found.getByText("Tagged", { exact: true }).first().waitFor({ timeout: 10_000 });
    await page.waitForTimeout(500);
    assert.equal(await found.getByText("Plain", { exact: true }).count(), 0, "a tag search must not list untagged notes");
    await page.keyboard.press("Escape");

    // Open note: the ··· menu adds a tag, and the Tags tab picks it up.
    await notes.getByRole("tab", { name: "Folders" }).click();
    await treeRow(notes, "Tagged").click();
    const editor = notes.frameLocator("iframe.notes-tab-editor:visible");
    await editor.getByRole("button", { name: "Note menu" }).click();
    const toggle = editor.getByRole("button", { name: /^Full width/ });
    assert.match(await toggle.evaluate(el => getComputedStyle(el).display), /flex/, "Full width and its state must be laid out apart");
    await editor.getByRole("button", { name: "Tags…" }).click();
    const panel = editor.locator('section[aria-label="Tags"]');
    await panel.getByLabel("New tag").fill("draft");
    await panel.getByLabel("New tag").press("Enter");
    await panel.getByText("#draft", { exact: true }).waitFor({ timeout: 10_000 });
    await panel.getByLabel("New tag").fill(long);
    await panel.getByLabel("New tag").press("Enter");
    const panelLongRemove = panel.getByRole("button", { name: `Remove tag ${long}` });
    await panelLongRemove.waitFor({ timeout: 10_000 });
    await assertNoOverflow(panel.locator("ul"), panelLongRemove, "tags panel");
    await panelLongRemove.click();
    await panel.getByRole("button", { name: `Remove tag ${long}` }).waitFor({ state: "detached", timeout: 10_000 });
    await notes.getByRole("tab", { name: "Tags" }).click();
    await notes.getByRole("button", { name: "#draft (1)" }).waitFor({ timeout: 10_000 });

    // Removing from the open note takes the tag out of the Tags tab too.
    await notes.getByRole("tab", { name: "Folders" }).click();
    await treeRow(notes, "Tagged").click();
    await editor.getByRole("button", { name: "Note menu" }).click();
    await editor.getByRole("button", { name: "Tags…" }).click();
    await editor.locator('section[aria-label="Tags"]').getByRole("button", { name: "Remove tag draft" }).click();
    await notes.getByRole("tab", { name: "Tags" }).click();
    await notes.getByRole("button", { name: "#draft (1)" }).waitFor({ state: "detached", timeout: 10_000 });

    // Escape closes the open note's Tags panel.
    await notes.getByRole("tab", { name: "Folders" }).click();
    await treeRow(notes, "Tagged").click();
    await editor.getByRole("button", { name: "Note menu" }).click();
    await editor.getByRole("button", { name: "Tags…" }).click();
    await editor.locator('section[aria-label="Tags"]').waitFor({ timeout: 10_000 });
    await editor.locator('section[aria-label="Tags"] input').press("Escape");
    await editor.locator('section[aria-label="Tags"]').waitFor({ state: "detached", timeout: 10_000 });
    console.log("notes-tags: add, case-insensitive repeat, remove, and Tags tab refresh passed");
} finally {
    await closeApp(app);
    await trial.cleanup();
}

console.log("notes-tags.e2e passed");
