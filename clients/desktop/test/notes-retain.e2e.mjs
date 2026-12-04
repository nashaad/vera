import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { performance } from "node:perf_hooks";

import { configureFauxHome, until } from "./faux-home.mjs";
import { MODIFIER, press, startTrial } from "./trial.mjs";

const cases = {
    "sidebar-5s": { placement: "sidebar", duration: 5_000 },
    "sidebar-60s": { placement: "sidebar", duration: 60_000 },
    "pane-5s": { placement: "pane", duration: 5_000 },
    "source-5s": { placement: "sidebar", duration: 5_000, source: true },
};
const name = process.argv[2];
if (process.argv.length !== 3 || !Object.hasOwn(cases, name)) {
    throw new Error(`Choose exactly one case: ${Object.keys(cases).join(", ")}`);
}
const selected = cases[name];
const trial = startTrial();
console.log(`Trial ${trial.home}`);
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

async function caretAt(editor) {
    return editor.evaluate((element) => {
        const selection = element.ownerDocument.getSelection();
        if (selection?.focusNode == null || !element.contains(selection.focusNode)) return undefined;
        const before = element.ownerDocument.createRange();
        before.selectNodeContents(element);
        before.setEnd(selection.focusNode, selection.focusOffset);
        return before.toString().length;
    });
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
    hostPids.add(await trial.waitForHost());
    console.log(`Connected trial host ${[...hostPids][0]}, app ${appProcess.pid}`);
    const path = "/x/vera.notes/notes";
    let selector;
    if (selected.placement === "sidebar") {
        await page.locator(`[data-extension-page="${path}"]`).click({ timeout: 45_000 });
        selector = 'main[data-page="extension"] iframe.browser-frame:visible';
    } else {
        await press(app, "B", [MODIFIER, "alt"]);
        const tile = page.locator(`[data-pane-tile="page:${path}"]`);
        if (await tile.isVisible().catch(() => false)) await tile.click();
        else {
            await page.locator("[data-pane-launcher]").click();
            await page.locator(`[data-pane-option="page:${path}"]`).click();
        }
        selector = '[data-location="rightPane"] iframe.browser-frame:visible';
    }
    const element = page.locator(selector).first();
    await element.waitFor({ timeout: 45_000 });
    const frameElement = await element.elementHandle();
    let frame;
    await until("Notes frame", async () => {
        frame = await frameElement?.contentFrame();
        return frame?.url().includes(path) === true;
    });
    await frame.getByRole("button", { name: "New", exact: true }).waitFor({ timeout: 45_000 });
    let prefix;
    await until("Notes API", async () => {
        prefix = await frame.evaluate(() => performance.getEntriesByType("resource")
            .find((entry) => /\/discover$/.test(entry.name))?.name.replace(/discover$/, ""));
        return prefix !== undefined;
    });
    const idWord = randomUUID().replaceAll("-", "");
    const title = `Crow ${idWord}`;
    const initial = `Crow ${idWord} keeps the treasure`;
    const created = await api(frame, prefix, "create", { title, text: initial });
    assert.equal(typeof created.id, "string");
    await frame.getByRole("button", { name: "Search notes" }).click();
    await page.getByRole("textbox", { name: "Command palette" }).fill(idWord);
    await page.getByRole("option").filter({ hasText: title }).first().click({ timeout: 30_000 });
    let editorFrame;
    await until("created note editor", async () => {
        editorFrame = page.frames().find(candidate => new URL(candidate.url()).searchParams.get("note") === created.id);
        return editorFrame !== undefined;
    });
    if (selected.source) {
        await editorFrame.getByRole("button", { name: "Note menu" }).click();
        await editorFrame.getByRole("button", { name: "Edit as Markdown" }).click();
    }
    const editor = editorFrame.locator('.cm-content[contenteditable="true"]');
    await editor.getByText(initial).waitFor({ timeout: 30_000 });
    const sentinel = randomUUID();
    await frame.evaluate((value) => { window.__retentionSentinel = value; }, sentinel);
    await editorFrame.evaluate((value) => { window.__retentionSentinel = value; }, sentinel);
    const prior = await api(frame, prefix, "read", { id: created.id });
    assert.equal(prior.text, initial);
    console.log(`Opened ${name}`);
    const metrics = [];
    const sample = async (when) => metrics.push({
        when,
        renderers: await app.evaluate(({ app: electronApp }) => electronApp.getAppMetrics()
            .filter((item) => item.type === "Tab").map((item) => ({ pid: item.pid, memory: item.memory, cpu: item.cpu }))),
    });
    await sample("connected");
    for (let cycle = 0; cycle < 2; cycle += 1) {
        const oldPid = trial.hostPid();
        assert.ok(oldPid);
        await editor.click();
        await editor.press(process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End");
        await page.evaluate(() => new Promise((resolve, reject) => {
            const timer = setTimeout(() => { unsubscribe(); reject(new Error("Identity poll timed out")); }, 10_000);
            const unsubscribe = window.veraDesktop.onEvent((event) => {
                if (event.type !== "frame") return;
                try {
                    if (JSON.parse(event.text).type !== "host_identity") return;
                } catch { return; }
                clearTimeout(timer);
                unsubscribe();
                resolve();
            });
        }));
        const previous = initial + (cycle === 0 ? "" : " alpha bravo");
        const suffix = cycle === 0 ? " alpha bravo" : " charlie delta";
        const expected = previous + suffix;
        await editor.pressSequentially(suffix);
        assert.equal(await editor.innerText(), expected);
        const caret = await caretAt(editor);
        assert.notEqual(caret, undefined, "the editor caret was not set");
        assert.equal((await api(frame, prefix, "read", { id: created.id })).text, previous, "edit saved before the stop");
        await trial.stopHost();
        const offlineAt = performance.now();
        await page.getByRole("button", { name: "Reconnect" }).waitFor({ timeout: 30_000 });
        console.log(`Outage ${cycle + 1} detected`);
        assert.equal(await frameElement.evaluate((element) => element.hidden && element.inert), true);
        const remaining = selected.duration - (performance.now() - offlineAt);
        if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, Math.ceil(remaining) + 20));
        assert.ok(performance.now() - offlineAt >= selected.duration, "outage shorter than requested");
        assert.equal(trial.hostPid(), undefined, "host restarted during outage");
        assert.equal(await frame.evaluate(() => window.__retentionSentinel), sentinel);
        assert.equal(await editorFrame.evaluate(() => window.__retentionSentinel), sentinel);
        await sample(`offline-${cycle + 1}`);
        await page.getByRole("button", { name: "Reconnect" }).click();
        const newPid = await trial.waitForHost();
        hostPids.add(newPid);
        assert.notEqual(newPid, oldPid);
        console.log(`Reconnected to trial host ${newPid}`);
        try {
            await until("visible retained frame", async () => await frameElement.evaluate(element => !element.hidden && !element.inert));
            await editor.press(process.platform === "darwin" ? "Meta+s" : "Control+s");
            await until("saved draft in real store", async () => {
                try { return (await api(frame, prefix, "read", { id: created.id })).text === expected; }
                catch { return false; }
            }, 60_000);
        } catch (error) {
            console.error(JSON.stringify({
                expected,
                notesDetached: frame.isDetached(),
                editorDetached: editorFrame.isDetached(),
                text: await editor.innerText({ timeout: 2_000 }).catch(() => undefined),
                status: await editorFrame.locator('[role="status"]').first().textContent({ timeout: 2_000 }).catch(() => undefined),
                stored: await api(frame, prefix, "read", { id: created.id }).catch(() => undefined),
                frames: page.frames().map((item) => item.url()),
            }));
            throw error;
        }
        assert.equal(await frame.evaluate(() => window.__retentionSentinel), sentinel);
        assert.equal(await editorFrame.evaluate(() => window.__retentionSentinel), sentinel);
        await until("visible retained frame", async () => await frameElement.evaluate((element) => !element.hidden && !element.inert));
        assert.equal(await caretAt(editor), caret, "editor caret changed during the outage");
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        await sample(`restored-${cycle + 1}`);
    }
    console.log(JSON.stringify({ case: name, rendererMetrics: metrics }));
    console.log(`${name} passed`);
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
