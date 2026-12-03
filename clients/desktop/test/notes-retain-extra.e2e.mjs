import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";

import { configureFauxHome, until } from "./faux-home.mjs";
import { closeApp, startTrial } from "./trial.mjs";

const cases = ["title", "extension", "quit-offline"];
const name = process.argv[2];
if (process.argv.length !== 3 || !cases.includes(name)) {
    throw new Error(`Choose exactly one case: ${cases.join(", ")}`);
}

const trial = startTrial();
const provider = createServer((request, response) => {
    request.resume();
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ data: [{ id: "crow-0" }] }));
});
const hostPids = new Set();
let appProcess;

function alive(pid) {
    try { process.kill(pid, 0); return true; }
    catch (error) { if (error.code === "ESRCH") return false; throw error; }
}

async function api(frame, prefix, route, body) {
    return frame.evaluate(async ({ prefix, route, body }) => {
        const response = await fetch(`${prefix}${route}`, {
            method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
        });
        if (!response.ok) throw new Error(`Notes ${route}: ${response.status}`);
        return response.json();
    }, { prefix, route, body });
}

async function identityPoll(page) {
    await page.evaluate(() => new Promise((resolve, reject) => {
        const timer = setTimeout(() => { unsubscribe(); reject(new Error("Identity poll timed out")); }, 10_000);
        const unsubscribe = window.veraDesktop.onEvent((event) => {
            if (event.type !== "frame") return;
            try { if (JSON.parse(event.text).type !== "host_identity") return; }
            catch { return; }
            clearTimeout(timer);
            unsubscribe();
            resolve();
        });
    }));
}

try {
    await new Promise((resolve, reject) => {
        provider.once("error", reject);
        provider.listen(0, "127.0.0.1", resolve);
    });
    configureFauxHome(trial.home, provider.address().port);
    const app = await trial.launch();
    appProcess = app.process();
    const page = await app.firstWindow();
    await page.waitForSelector('.app[data-sessions="0"]', { timeout: 45_000 });
    const oldPid = await trial.waitForHost();
    hostPids.add(oldPid);
    const path = name === "extension" ? "/x/vera.artifacts/artifacts" : "/x/vera.notes/notes";
    await page.locator(`[data-extension-page="${path}"]`).click({ timeout: 45_000 });
    const element = page.locator('main[data-page="extension"] iframe.browser-frame:visible').first();
    await element.waitFor({ timeout: 45_000 });
    const frameElement = await element.elementHandle();
    let frame;
    await until("extension frame", async () => {
        frame = await frameElement.contentFrame();
        return frame?.url().includes(path) === true;
    });
    const sentinel = randomUUID();
    await frame.evaluate((value) => { window.__retentionSentinel = value; }, sentinel);

    let titleInput;
    let editor;
    let expectedTitle;
    let selection;
    let scrollPosition;
    if (name !== "extension") {
        await frame.getByRole("button", { name: "New", exact: true }).waitFor({ timeout: 45_000 });
        let prefix;
        await until("Notes API", async () => {
            prefix = await frame.evaluate(() => performance.getEntriesByType("resource")
                .find((entry) => /\/discover$/.test(entry.name))?.name.replace(/discover$/, ""));
            return prefix !== undefined;
        });
        const word = randomUUID().replaceAll("-", "");
        const title = `Crow ${word}`;
        const beginning = `Crow ${word} guards the treasure`;
        const initial = name === "title"
            ? `${beginning}\n${Array.from({ length: 80 }, (_, index) => `Passage ${index} stays on the page.`).join("\n")}`
            : beginning;
        const created = await api(frame, prefix, "create", { title, text: initial });
        assert.equal(typeof created.id, "string");
        await frame.getByLabel("Search notes").fill(word);
        await frame.locator(".notes-row", { hasText: title }).first().click({ timeout: 30_000 });
        titleInput = frame.locator(".notes-title");
        await until("created note", async () => await titleInput.inputValue() === title);
        editor = frame.locator('.cm-content[contenteditable="true"]');
        await editor.getByText(beginning).waitFor({ timeout: 30_000 });
        await identityPoll(page);
        if (name === "title") {
            await titleInput.click();
            await titleInput.press("End");
            await titleInput.pressSequentially(" pirate");
            expectedTitle = `${title} pirate`;
            await titleInput.evaluate((input) => input.setSelectionRange(5, 5));
            selection = await titleInput.evaluate((input) => ({ start: input.selectionStart, end: input.selectionEnd }));
            scrollPosition = await frame.locator(".notes-note-body").evaluate((node) => {
                node.scrollTop = 300;
                return node.scrollTop;
            });
            assert.ok(scrollPosition > 0, "the note did not scroll");
            assert.equal(await titleInput.inputValue(), expectedTitle);
        } else {
            await editor.click();
            await editor.press("End");
        }
    } else {
        await identityPoll(page);
    }

    await trial.stopHost();
    if (name === "quit-offline") {
        await editor.pressSequentially(" unsaved crow draft");
        assert.match(await editor.innerText(), /unsaved crow draft/);
    }
    await page.getByRole("button", { name: "Reconnect" }).waitFor({ timeout: 30_000 });
    assert.equal(trial.hostPid(), undefined);
    assert.equal(await frameElement.evaluate((node) => node.hidden && node.inert), true);
    assert.equal(await frame.evaluate(() => window.__retentionSentinel), sentinel);

    if (name === "quit-offline") {
        await closeApp(app);
        await until("desktop process exit", async () => !alive(appProcess.pid), 15_000);
        console.log("quit-offline passed: desktop exited while disconnected; unsaved draft may be lost, recovery is not asserted");
    } else {
        if (name === "title") {
            assert.equal(await titleInput.inputValue(), expectedTitle);
            assert.deepEqual(await titleInput.evaluate((input) => ({ start: input.selectionStart, end: input.selectionEnd })), selection);
        }
        await page.getByRole("button", { name: "Reconnect" }).click();
        const newPid = await trial.waitForHost();
        hostPids.add(newPid);
        assert.notEqual(newPid, oldPid);
        await until("restored frame", async () => await frameElement.evaluate((node) => node.isConnected && !node.hidden && !node.inert));
        assert.equal(await frame.evaluate(() => window.__retentionSentinel), sentinel);
        if (name === "title") {
            assert.equal(await titleInput.inputValue(), expectedTitle);
            assert.deepEqual(await titleInput.evaluate((input) => ({ start: input.selectionStart, end: input.selectionEnd })), selection);
            await until("restored scroll position", async () => Math.abs(await frame.locator(".notes-note-body").evaluate((node) => node.scrollTop) - scrollPosition) < 2, 10_000);
            console.log("title passed: edited title, caret and scroll survived in the same frame; title retry is not asserted");
        } else {
            console.log("extension passed: Artifacts frame stayed hidden and inert offline and survived reconnect");
        }
    }
} finally {
    try {
        try {
            const current = trial.hostPid();
            if (current !== undefined) hostPids.add(current);
            await trial.cleanup();
        } finally {
            if (appProcess && (appProcess.exitCode === null && appProcess.signalCode === null || alive(appProcess.pid))) {
                throw new Error(`Trial app ${appProcess.pid} remains alive`);
            }
            for (const pid of hostPids) if (alive(pid)) throw new Error(`Trial host ${pid} remains alive`);
            console.log(`Trial app and ${hostPids.size} host(s) exited`);
        }
    } finally {
        provider.closeAllConnections();
        if (provider.listening) await new Promise((resolve, reject) => provider.close((error) => error ? reject(error) : resolve()));
    }
}
