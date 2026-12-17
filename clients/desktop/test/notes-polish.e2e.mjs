import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { closeApp, startTrial } from "./trial.mjs";

const trial = startTrial();

async function notesWindow(app) {
    const page = await app.firstWindow();
    await page.waitForSelector('.app[data-sessions="0"]', { timeout: 45_000 });
    await trial.waitForHost();
    await page.locator('[data-extension-page="/x/vera.notes/notes"]').click({ timeout: 45_000 });
    const notes = page.frameLocator('iframe.browser-frame[title="Notes"]:visible').first();
    await notes.locator(".notes-page").waitFor({ timeout: 30_000 });
    return { page, notes };
}

// The store file of the trial home. Writes here fire the same triggers as the host, so the library marker moves.
function storeFile() {
    const dir = join(trial.home, "extension-data", "vera.notes");
    const database = readdirSync(dir).find(name => name.endsWith(".db") || name.endsWith(".sqlite"));
    assert.ok(database, "notes store exists in the trial home");
    return join(dir, database);
}

// Python's sqlite3 module keeps the FTS triggers writable; the sqlite3 CLI rejects them as unsafe.
const SQL_HELPER = `
import json, sqlite3, sys
db = sqlite3.connect(sys.argv[1], timeout=5)
cur = db.execute(sys.argv[2], json.loads(sys.argv[3]))
rows = cur.fetchall()
db.commit()
print(json.dumps(rows))
`;

function sql(statement, params = []) {
    const out = execFileSync("python3", ["-c", SQL_HELPER, storeFile(), statement, JSON.stringify(params)], { encoding: "utf8" });
    return JSON.parse(out);
}

// Writes a body revision the way the store does, so the open editor sees a change from another writer.
function externalBodyEdit(id, transform) {
    const [[rev, text]] = sql("SELECT head_rev, text FROM documents WHERE id=?", [id]);
    const next = transform(text);
    const now = Date.now();
    sql("UPDATE documents SET text=?, bytes=?, head_rev=?, updated_at=? WHERE id=?", [next, Buffer.byteLength(next), rev + 1, now, id]);
    sql(
        "INSERT INTO revisions(doc,rev,base_rev,author,kind,reverse_patch,snapshot,created_at) VALUES(?,?,?,?, 'save', NULL, ?, ?)",
        [id, rev + 1, rev, "other", next, now],
    );
}

async function waitUntil(condition, description, timeout = 15_000) {
    const deadline = Date.now() + timeout;
    while (!condition()) {
        if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${description}`);
        await new Promise(resolve => setTimeout(resolve, 100));
    }
}

const app = await trial.launch();
try {
    const { page, notes } = await notesWindow(app);
    const rootRow = notes.locator('.notes-tree-item[data-key=""]').first();
    await rootRow.click({ button: "right" });
    await notes.getByRole("menuitem", { name: "New note", exact: true }).click();
    const title = notes.locator(".notes-title");
    await title.fill("Quarterly plan");
    await title.press("Enter");
    const row = notes.locator(".notes-tree-item").filter({ hasText: "Quarterly plan" }).first();
    await row.waitFor({ timeout: 30_000 });
    const [[id]] = sql("SELECT id FROM documents WHERE title=? AND deleted_at IS NULL", ["Quarterly plan"]);
    assert.ok(id, "the new note is stored");

    await title.evaluate(el => el.blur());

    // A change from another window: the stored title moves, and the page follows without a reload.
    sql("UPDATE documents SET title=? WHERE id=?", ["Quarterly plan revised", id]);
    await notes.locator(".notes-tree-item").filter({ hasText: "Quarterly plan revised" }).first().waitFor({ timeout: 15_000 });
    await notes.locator(".notes-tab-title").filter({ hasText: "Quarterly plan revised" }).first().waitFor({ timeout: 15_000 });

    // A redraw leaves the list where it was, with the focused row scrolled out of view.
    const addNote = name => sql(
        "INSERT INTO documents(id,title,kind,head_rev,text,bytes,created_at,updated_at) VALUES(?,?,'markdown',1,'',0,?,?)",
        [randomUUID(), name, Date.now(), Date.now()],
    );
    for (let index = 10; index < 50; index++) addNote(`Scroll ${index}`);
    const named = name => notes.locator(`.notes-tree-item[title="${name}"]`).first();
    await named("Scroll 49").waitFor({ timeout: 15_000 });
    await rootRow.click();
    await named("Scroll 49").waitFor({ timeout: 15_000 });
    const list = notes.locator(".notes-tree-items");
    await rootRow.focus();
    const before = await list.evaluate(el => {
        el.scrollTop = 300;
        return el.scrollTop;
    });
    assert.ok(before > 0, "the tree scrolls");
    addNote("Scroll 50");
    await named("Scroll 50").waitFor({ state: "attached", timeout: 15_000 });
    assert.equal(await list.evaluate(el => el.scrollTop), before);

    // A body change from another writer lands in the open clean note, and the caret keeps its text.
    const editor = notes.frameLocator("iframe.notes-tab-editor:visible");
    const body = editor.locator(".cm-content").first();
    await body.click();
    await page.keyboard.insertText("First line\nSecond line");
    await waitUntil(() => sql("SELECT text FROM documents WHERE id=?", [id])[0]?.[0]?.includes("Second line"), "the body is saved");
    await editor.locator(".cm-line").filter({ hasText: "Second line" }).first().click();
    await page.keyboard.press("End");
    externalBodyEdit(id, text => `Intro added above\n${text}`);
    await editor.locator(".cm-line").filter({ hasText: "Intro added above" }).first().waitFor({ timeout: 2_000 });
    await editor.getByRole("status").getByText("Updated", { exact: true }).waitFor({ timeout: 2_000 });
    assert.equal(await editor.getByRole("button", { name: "View change" }).count(), 0);
    await page.keyboard.insertText("!");
    await waitUntil(() => sql("SELECT text FROM documents WHERE id=?", [id])[0]?.[0]?.includes("Second line!"), "the caret stayed on Second line");

    // Notes made through the store, with an optional folder.
    const makeNote = (name, text, folder) => {
        const noteId = randomUUID();
        sql(
            "INSERT INTO documents(id,title,kind,head_rev,text,bytes,created_at,updated_at) VALUES(?,?,'markdown',1,?,?,?,?)",
            [noteId, name, text, Buffer.byteLength(text), Date.now(), Date.now()],
        );
        sql("INSERT INTO revisions(doc,rev,base_rev,author,kind,reverse_patch,snapshot,created_at) VALUES(?,1,0,'other','save',NULL,?,?)", [noteId, text, Date.now()]);
        if (folder) sql("INSERT INTO note_membership(doc,folder) VALUES(?,?)", [noteId, folder]);
        return noteId;
    };
    const stored = noteId => sql("SELECT text FROM documents WHERE id=?", [noteId])[0]?.[0];
    const openNote = async name => {
        await named(name).waitFor({ timeout: 15_000 });
        await named(name).click();
        await notes.locator(".notes-tab-title").filter({ hasText: name }).first().waitFor({ timeout: 10_000 });
    };

    // Undo after another writer's change cannot cross it, and nothing corrupt is saved.
    const undoId = makeNote("Undo target", "LINE ONE\nLINE TWO");
    await openNote("Undo target");
    const ed = notes.frameLocator("iframe.notes-tab-editor:visible");
    await ed.locator(".cm-line").filter({ hasText: "LINE TWO" }).first().click();
    await page.keyboard.press("End");
    await page.keyboard.insertText(" mine");
    await page.keyboard.press("ControlOrMeta+s");
    await waitUntil(() => stored(undoId) === "LINE ONE\nLINE TWO mine", "my edit is saved");
    externalBodyEdit(undoId, () => "LINE ONE\nREWRITTEN BY AGENT");
    await ed.locator(".cm-line").filter({ hasText: "REWRITTEN BY AGENT" }).first().waitFor({ timeout: 5_000 });
    await page.keyboard.press("ControlOrMeta+z");
    await page.keyboard.press("ControlOrMeta+z");
    await new Promise(resolve => setTimeout(resolve, 500));
    assert.equal((await ed.locator(".cm-content").first().innerText()).replace(/\s+/g, ""), "LINEONEREWRITTENBYAGENT");
    assert.equal(stored(undoId), "LINE ONE\nREWRITTEN BY AGENT");

    // Cmd+Shift+N works with the caret in the note body.
    await ed.locator(".cm-content").first().click();
    await page.keyboard.press("ControlOrMeta+Shift+n");
    await notes.locator(".notes-tab-title").filter({ hasText: "Untitled note" }).first().waitFor({ timeout: 5_000 });

    // A note deleted by another writer keeps its text, says so, and never traps the page.
    const doomed = makeNote("Doomed note", "precious words");
    await openNote("Doomed note");
    await ed.locator(".cm-content").first().click();
    await page.keyboard.insertText(" extra");
    sql("UPDATE documents SET deleted_at=? WHERE id=?", [Date.now(), doomed]);
    await notes.locator(".notes-deleted").waitFor({ timeout: 15_000 });
    assert.ok((await notes.locator(".notes-deleted").innerText()).includes("This note was deleted"));
    assert.ok((await ed.locator(".cm-content").first().innerText()).includes("precious words extra"), "the text stays");
    await page.keyboard.press("ControlOrMeta+s");
    await ed.getByText("This note was deleted", { exact: true }).waitFor({ timeout: 5_000 });
    assert.equal(await ed.getByText("note not found").count(), 0);
    await notes.getByRole("button", { name: "Save as new note" }).click();
    await notes.locator(".notes-deleted").waitFor({ state: "detached", timeout: 10_000 });
    assert.equal(sql("SELECT count(*) FROM documents WHERE title=? AND text LIKE ? AND deleted_at IS NULL", ["Doomed note", "%precious words extra%"])[0][0], 1);
    // Close tab works again after another deletion.
    const second = makeNote("Doomed two", "x");
    await openNote("Doomed two");
    sql("UPDATE documents SET deleted_at=? WHERE id=?", [Date.now(), second]);
    await notes.locator(".notes-deleted").waitFor({ timeout: 15_000 });
    await notes.locator('.notes-tab[aria-selected="true"] .notes-tab-close').click();
    await notes.locator(".notes-deleted").waitFor({ state: "detached", timeout: 10_000 });

    // Header and selection follow the real target when no note is open.
    const folderId = randomUUID();
    sql("INSERT INTO note_folders(id,parent,title) VALUES(?,NULL,?)", [folderId, "Inner"]);
    makeNote("In inner", "inside", folderId);
    await named("Inner").waitFor({ timeout: 15_000 });
    await named("Inner").click();
    await openNote("In inner");
    assert.equal((await notes.locator(".discovery-heading h1").innerText()).trim(), "Inner");
    while (await notes.locator(".notes-tab-close:visible").count() > 0) {
        await notes.locator('.notes-tab[aria-selected="true"] .notes-tab-close').click();
        await new Promise(resolve => setTimeout(resolve, 300));
    }
    assert.equal((await notes.locator(".discovery-heading h1").innerText()).trim(), "Notes");
    assert.equal(await notes.locator('.notes-tree-item[aria-current="true"][title="Inner"]').count(), 0);

    // Twenty tabs scroll sideways with an overflow cue, and the tab-cap notice clears without moving the layout.
    sql("UPDATE documents SET deleted_at=? WHERE title LIKE 'Scroll %'", [Date.now()]);
    for (let index = 0; index < 22; index++) makeNote(`Tab ${index}`, "t");
    const top = () => notes.locator(".notes-tree-items").evaluate(el => el.getBoundingClientRect().top);
    let shifted = 0;
    for (let index = 0; index < 22; index++) {
        await named(`Tab ${index}`).waitFor({ timeout: 15_000 });
        if (index === 21) shifted = await top();
        await named(`Tab ${index}`).click({ modifiers: ["ControlOrMeta"] });
        await new Promise(resolve => setTimeout(resolve, 150));
    }
    assert.ok(await notes.locator(".notes-tabs.overflow-start, .notes-tabs.overflow-end").count() > 0, "overflow cue shown");
    assert.ok(await notes.locator(".notes-tab").count() <= 20);
    await notes.locator(".notes-notice").filter({ hasText: "to keep 20 tabs open" }).waitFor({ timeout: 2_000 });
    assert.equal(await top(), shifted, "the notice does not move the tree");
    await notes.locator(".notes-notice").filter({ hasText: "to keep 20 tabs open" }).waitFor({ state: "hidden", timeout: 9_000 });

    await openNote("Quarterly plan revised");
    // With an unsaved edit the draft stays, and the change waits behind View change.
    await editor.getByRole("button", { name: "Note menu" }).click();
    await editor.getByRole("button", { name: "Save automatically" }).click();
    await editor.locator(".cm-line").filter({ hasText: "Second line!" }).first().click();
    await page.keyboard.press("End");
    await page.keyboard.insertText(" typed");
    externalBodyEdit(id, text => text.replace("Intro added above", "Intro changed again"));
    await editor.getByRole("button", { name: "View change" }).waitFor({ timeout: 2_000 });
    await editor.getByRole("status").filter({ hasText: "Note changed" }).waitFor({ timeout: 2_000 });
    assert.ok((await editor.locator(".cm-content").first().innerText()).includes("typed"), "the unsaved edit stays in the draft");
    assert.ok(!(await editor.locator(".cm-content").first().innerText()).includes("Intro changed again"), "the incoming text is not applied");
} finally {
    await closeApp(app);
    await trial.cleanup();
}
console.log("notes-polish.e2e passed");
