import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { closeApp, startTrial } from "./trial.mjs";

const MIB = 1024 * 1024;
const artifacts = process.env.VERA_NOTE_IMAGE_ARTIFACTS;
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
    return { page, notes, editor };
}

async function treeRow(notes, title) {
    return notes.locator(".notes-tree-item").filter({ hasText: title }).first();
}

// Files named img_* under any images folder in the trial home. Stored images live in <profile>/images.
function storedImages(root) {
    const found = [];
    const walk = (dir) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const path = join(dir, entry.name);
            if (entry.isDirectory()) {
                if (entry.name === "images") {
                    for (const file of readdirSync(path)) if (file.startsWith("img_")) found.push(join(path, file));
                } else walk(path);
            }
        }
    };
    walk(root);
    return found;
}

// Link and image rows of the notes store in a trial home, for diagnosing a missing image.
function linkRows(home) {
    const dir = join(home, "extension-data", "vera.notes");
    let database;
    try {
        database = readdirSync(dir).find(name => name.endsWith(".db") || name.endsWith(".sqlite"));
    } catch (error) {
        return `unreadable (${error.code ?? error.message})`;
    }
    if (!database) return "no database";
    const sql = "SELECT doc, path, item, unlinked_at FROM links; SELECT id, unlinked_at FROM image_items;";
    return execFileSync("sqlite3", ["-separator", "|", join(dir, database), sql], { encoding: "utf8" }).trim().replaceAll("\n", "; ");
}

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
    const run = mode => execFileSync("osascript", ["-l", "JavaScript", "-e", PASTEBOARD_SCRIPT, mode, path]);
    if (process.platform !== "darwin") return () => {};
    run("save");
    return () => run("restore");
}

// Drags a file from disk to a point of the window, as a drag from Finder does.
async function dropFileAt(page, x, y, path) {
    const session = await page.context().newCDPSession(page);
    const data = { items: [], files: [path], dragOperationsMask: 1 };
    for (const type of ["dragEnter", "dragOver", "drop"]) await session.send("Input.dispatchDragEvent", { type, x, y, data });
    await session.detach();
}

async function dropFile(page, target, path) {
    const box = await target.boundingBox();
    await dropFileAt(page, box.x + box.width / 2, box.y + box.height / 2, path);
}

// Links the store has let go of; a stored image that shows "image not found" has one.
function unlinkedLinks(home) {
    const dir = join(home, "extension-data", "vera.notes");
    const database = readdirSync(dir).find(name => name.endsWith(".db") || name.endsWith(".sqlite"));
    return Number(execFileSync("sqlite3", [join(dir, database), "SELECT count(*) FROM links WHERE unlinked_at IS NOT NULL"], { encoding: "utf8" }).trim());
}

// Builds a large PNG: a smooth gradient with mild noise. The PNG exceeds 1 MiB, and a photo-like image
// resizes under the stored cap. Full-range per-pixel noise would stay over the cap at every allowed size.
async function noisePng(editor, width, height) {
    return editor.evaluate(async (_el, { width, height }) => {
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d");
        const image = context.createImageData(width, height);
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const offset = (y * width + x) * 4;
                const shade = Math.round(255 * (x / width + y / height) / 2);
                const noise = Math.round(Math.random() * 16 - 8);
                const value = Math.min(255, Math.max(0, shade + noise));
                image.data[offset] = value;
                image.data[offset + 1] = Math.min(255, Math.max(0, value + 20));
                image.data[offset + 2] = Math.min(255, Math.max(0, 255 - value));
                image.data[offset + 3] = 255;
            }
        }
        context.putImageData(image, 0, 0);
        const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let binary = "";
        for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        return btoa(binary);
    }, { width, height });
}

let app = await trial.launch();
const restoreClipboard = keepClipboard(join(trial.trialRoot, "clipboard.plist"));
try {
    const view = await notesWindow(app, true);
    await view.notes.locator(".notes-page").waitFor({ timeout: 30_000 });
    const rootRow = view.notes.locator('.notes-tree-item[data-key=""]').first();
    await rootRow.click({ button: "right" });
    await view.notes.getByRole("menuitem", { name: "New note", exact: true }).click();
    await view.editor.waitFor({ timeout: 30_000 });
    const title = view.notes.locator(".notes-title");
    const small = await noisePng(view.editor, 200, 120);
    await title.click();
    await pasteImage(app, small);
    await view.notes.getByText("Click in the note body to paste an image.").waitFor({ timeout: 10_000 });

    // Paste into a blank draft with nothing typed: the note is saved first, then the image attaches.
    await view.editor.click();
    const large = await noisePng(view.editor, 2400, 1600);
    const largeBytes = Buffer.from(large, "base64").length;
    assert.ok(largeBytes > MIB, `source PNG must exceed 1 MiB to exercise the resize path, got ${largeBytes}`);
    await pasteImage(app, large);
    const markdown = await waitFor(async () => {
        const text = await view.editor.evaluate(el => el.textContent);
        return text.includes("pasted-") ? text : undefined;
    }, "pasted markdown in the editor").catch(async (error) => {
        const status = await view.notes.frameLocator("iframe.notes-tab-editor").locator('[role="status"]').allTextContents();
        const text = await view.editor.evaluate(el => el.textContent);
        throw new Error(`${error.message}; editor text ${JSON.stringify(text)}; status ${JSON.stringify(status)}`);
    });
    assert.ok(markdown.includes("pasted-"));

    // The pasted image must render in the open note, before any save-and-reopen: no image widget is broken
    // and every image widget has decoded.
    const editorFrame = view.notes.frameLocator("iframe.notes-tab-editor:visible");
    await waitFor(async () => {
        const state = await editorFrame.locator(".cm-md-image img").evaluateAll(images => images.map(el => ({ src: el.src, decoded: el.complete && el.naturalWidth > 0 })));
        const broken = await editorFrame.locator(".cm-md-image-broken").count();
        // One image was pasted, so exactly one widget must show it.
        return state.length === 1 && broken === 0 && state[0].decoded ? state : undefined;
    }, "pasted image rendered in the open note", 15_000).catch(async (error) => {
        const widgets = await editorFrame.locator(".cm-md-image").evaluateAll(nodes => nodes.map(node => node.outerHTML.slice(0, 400)));
        throw new Error(`${error.message}; widgets ${JSON.stringify(widgets)}; links ${linkRows(trial.home)}`);
    });

    const stored = await waitFor(() => storedImages(trial.trialRoot)[0], "stored image file");
    const storedSize = statSync(stored).size;
    assert.ok(storedSize <= MIB, `stored image is ${storedSize} bytes, over the 1 MiB cap`);
    assert.ok(storedSize < largeBytes, "stored image must be smaller than the source");
    console.log(`source ${largeBytes} bytes, stored ${storedSize} bytes at ${stored}`);

    // Full-window screenshot with small text, pasted the same way to check readability.
    const shot = await view.page.screenshot({ type: "png" });
    const screenshotBase64 = shot.toString("base64");
    await pasteImage(app, screenshotBase64);
    await waitFor(() => storedImages(trial.trialRoot).length === 2, "second stored image");
    if (artifacts) {
        mkdirSync(artifacts, { recursive: true });
        writeFileSync(join(artifacts, "window-source.png"), shot);
    }

    const dropped = join(trial.trialRoot, "dropped.png");
    writeFileSync(dropped, Buffer.from(small, "base64"));
    await dropFile(view.page, view.notes.locator("iframe.notes-tab-editor:visible"), dropped);
    await waitFor(() => storedImages(trial.trialRoot).length === 3, "dropped image");

    const name = await view.notes.locator(".notes-title");
    await name.fill("Image log");
    await name.press("Enter");
    await (await treeRow(view.notes, "Image log")).waitFor({ timeout: 30_000 });

    await closeApp(app);
    app = await trial.launch();
    const reopened = await notesWindow(app, false);
    await reopened.notes.locator(".notes-page").waitFor({ timeout: 30_000 });
    await reopened.notes.getByRole("tab", { name: "Image log" }).waitFor({ timeout: 30_000 });
    // The live preview also keeps a hidden widget with the raw ref; the resolved one carries the image URL.
    const image = reopened.notes.frameLocator("iframe.notes-tab-editor:visible").locator('img[src*="/api/image?"]').first();
    await image.waitFor({ timeout: 30_000 });
    const dims = await waitFor(async () => {
        const size = await image.evaluate(el => (el.complete && el.naturalWidth > 0 ? { w: el.naturalWidth, h: el.naturalHeight } : undefined));
        return size;
    }, "image decoded after relaunch");
    assert.ok(dims.w > 0 && dims.h > 0);
    console.log(`rendered after relaunch at ${dims.w}x${dims.h}`);
    if (artifacts) {
        copyFileSync(stored, join(artifacts, "stored.webp"));
        await image.screenshot({ path: join(artifacts, "rendered.png") });
        writeFileSync(join(artifacts, "dimensions.txt"), `stored ${storedSize} bytes; rendered ${dims.w}x${dims.h}\n`);
    }
    // Drops on inline code and inside a fenced code block keep the reference as an image, still linked after the autosave.
    const session = reopened;
    await session.notes.locator('.notes-tree-item[data-key=""]').first().click({ button: "right" });
    await session.notes.getByRole("menuitem", { name: "New note", exact: true }).click();
    await session.editor.waitFor({ timeout: 30_000 });
    await session.notes.locator(".notes-title").fill("Code drops");
    await session.notes.locator(".notes-title").press("Enter");
    await (await treeRow(session.notes, "Code drops")).waitFor({ timeout: 30_000 });
    await session.editor.click();
    const codeFrame = session.notes.frameLocator("iframe.notes-tab-editor:visible");
    const codeFrameBox = () => session.notes.locator("iframe.notes-tab-editor:visible").boundingBox();
    const imageCount = async () => ((await session.editor.evaluate(el => el.cmTile.root.view.state.doc.toString())).match(/!\[\]\(pasted-/g) ?? []).length;
    await session.editor.evaluate(el => {
        const state = el.cmTile.root.view.state;
        el.cmTile.root.view.dispatch({ changes: { from: state.doc.length, insert: "Use `npm install` here\n\n```js\nconst a = 1;\nconst b = 2;\n```\n" } });
    });
    const dropOnText = async (needle) => {
        const before = await imageCount();
        const frameBox = await codeFrameBox();
        const point = await session.editor.evaluate((el, needle) => {
            const state = el.cmTile.root.view;
            const rect = state.coordsAtPos(state.state.doc.toString().indexOf(needle));
            return { x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2 };
        }, needle);
        await dropFileAt(session.page, frameBox.x + point.x, frameBox.y + point.y, dropped);
        await waitFor(async () => (await imageCount()) === before + 1, `image reference after a drop on ${needle}`, 15_000);
        await waitFor(async () => {
            const state = await codeFrame.locator(".cm-md-image img").evaluateAll(images => images.map(el => el.complete && el.naturalWidth > 0));
            return state.length === before + 1 && state.every(Boolean) && (await codeFrame.locator(".cm-md-image-broken").count()) === 0;
        }, `every image drawn after a drop on ${needle}`, 15_000).catch(async (error) => {
            const widgets = await codeFrame.locator(".cm-md-image").evaluateAll(nodes => nodes.map(node => node.outerHTML.slice(0, 300)));
            throw new Error(`${error.message}; widgets ${JSON.stringify(widgets)}`);
        });
    };
    await dropOnText("install");
    const afterCode = await session.editor.evaluate(el => el.cmTile.root.view.state.doc.toString());
    assert.ok(afterCode.includes("Use `npm install`!["), "the inline code stays whole with the image after it");
    await dropOnText("const b");
    assert.ok((await session.editor.evaluate(el => el.cmTile.root.view.state.doc.toString())).includes("```\n\n![]("), "the image goes below the code block");
    // Past the autosave delay, so any link the save let go of is recorded.
    await new Promise(resolve => setTimeout(resolve, 3000));
    assert.equal(unlinkedLinks(trial.home), 0, `no image link may be unlinked: ${linkRows(trial.home)}`);

    // Drops on the empty space under a short note land in the editor, after its text.
    await session.notes.locator('.notes-tree-item[data-key=""]').first().click({ button: "right" });
    await session.notes.getByRole("menuitem", { name: "New note", exact: true }).click();
    await session.editor.waitFor({ timeout: 30_000 });
    await session.notes.locator(".notes-title").fill("Blank space");
    await session.notes.locator(".notes-title").press("Enter");
    await (await treeRow(session.notes, "Blank space")).waitFor({ timeout: 30_000 });
    await session.editor.click();
    await session.editor.evaluate(el => {
        const view = el.cmTile.root.view;
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "Short" } });
    });
    const blankDocument = () => session.editor.evaluate(el => el.cmTile.root.view.state.doc.toString());
    const dropAtFrameFraction = async (fraction) => {
        const frameBox = await codeFrameBox();
        const x = await session.editor.evaluate(el => {
            const rect = el.cmTile.root.view.coordsAtPos(0);
            return (rect.left + rect.right) / 2;
        });
        await dropFileAt(session.page, frameBox.x + x, frameBox.y + frameBox.height * fraction, dropped);
    };
    const referencesUntil = (count) => waitFor(async () => {
        const text = await blankDocument();
        return (text.match(/!\[\]\(pasted-/g) ?? []).length === count ? text : undefined;
    }, `${count} image reference(s) in Blank space`, 15_000);
    const imagesDrawn = (count) => waitFor(async () => {
        const state = await codeFrame.locator(".cm-md-image img").evaluateAll(images => images.map(el => el.complete && el.naturalWidth > 0));
        return state.length === count && state.every(Boolean) && (await codeFrame.locator(".cm-md-image-broken").count()) === 0;
    }, `${count} image(s) drawn in Blank space`, 15_000);

    await dropAtFrameFraction(0.6);
    const oneReference = await referencesUntil(1);
    assert.match(oneReference.trim(), /^Short!\[\]\(pasted-\S+\)$/, `the first image must follow Short directly: ${JSON.stringify(oneReference)}`);
    await imagesDrawn(1);

    await dropAtFrameFraction(0.95);
    const twoReferences = await referencesUntil(2);
    assert.equal(twoReferences.trim().split("\n").length, 1, `both references must share one line: ${JSON.stringify(twoReferences)}`);
    await imagesDrawn(2);

    // A file that is not an image is refused with a message, and its contents stay out of the note.
    const textFile = join(trial.trialRoot, "dropped.txt");
    writeFileSync(textFile, "contents of a text file");
    const frameAt = await codeFrameBox();
    const onText = await session.editor.evaluate(el => {
        const rect = el.cmTile.root.view.coordsAtPos(2);
        return { x: rect.left, y: (rect.top + rect.bottom) / 2 };
    });
    await dropFileAt(session.page, frameAt.x + onText.x, frameAt.y + onText.y, textFile);
    await codeFrame.locator('[role="status"]', { hasText: "Use a PNG, JPEG, GIF or WebP image." }).waitFor({ timeout: 15_000 });

    await new Promise(resolve => setTimeout(resolve, 3000));
    assert.equal(await blankDocument(), twoReferences, "a dropped text file must not change the note");
    assert.equal(unlinkedLinks(trial.home), 0, `no image link may be unlinked after Blank space drops: ${linkRows(trial.home)}`);

} finally {
    restoreClipboard();
    await closeApp(app);
    await trial.cleanup();
}

console.log("notes-image.e2e passed");
