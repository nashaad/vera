import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";

import { configureFauxHome, until } from "./faux-home.mjs";
import { startTrial } from "./trial.mjs";

const trial = startTrial();
const provider = createServer((request, response) => {
    request.resume();
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ data: [{ id: "crow-0" }] }));
});
const hostPids = new Set();
let appProcess;
let releaseSave;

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
    const path = "/x/vera.notes/notes";
    await page.locator(`[data-extension-page="${path}"]`).click({ timeout: 45_000 });
    const element = page.locator('main[data-page="extension"] iframe.browser-frame:visible').first();
    await element.waitFor({ timeout: 45_000 });
    const handle = await element.elementHandle();
    let frame;
    await until("Notes frame", async () => {
        frame = await handle.contentFrame();
        return frame?.url().includes(path) === true;
    });
    await frame.getByRole("button", { name: "New", exact: true }).waitFor({ timeout: 45_000 });
    let prefix;
    await until("Notes API", async () => {
        prefix = await frame.evaluate(() => performance.getEntriesByType("resource")
            .find((entry) => /\/discover$/.test(entry.name))?.name.replace(/discover$/, ""));
        return prefix !== undefined;
    });
    const word = randomUUID().replaceAll("-", "");
    const title = `Crow ${word}`;
    const initial = `Crow ${word} keeps the treasure`;
    const created = await api(frame, prefix, "create", { title, text: initial });
    await frame.getByLabel("Search notes").fill(word);
    await frame.locator(".notes-row", { hasText: title }).first().click({ timeout: 30_000 });
    await until("created note", async () => await frame.locator(".notes-title").inputValue() === title);
    const editor = frame.locator('.cm-content[contenteditable="true"]');
    await editor.getByText(initial).waitFor({ timeout: 30_000 });
    const sentinel = randomUUID();
    await frame.evaluate((value) => { window.__retentionSentinel = value; }, sentinel);

    let acceptSave;
    let failSave;
    const committed = new Promise((resolve, reject) => { acceptSave = resolve; failSave = reject; });
    const held = new Promise((resolve) => { releaseSave = resolve; });
    const routePattern = `${prefix}save`;
    const holdReply = async (route) => {
        try {
            const response = await route.fetch();
            acceptSave(response.status());
            await held;
            await route.abort("failed");
        } catch (error) {
            failSave(error);
        }
    };
    await page.route(routePattern, holdReply);
    await editor.click();
    await editor.press(process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End");
    await editor.pressSequentially(" alpha");
    const saveStatus = await Promise.race([
        committed,
        new Promise((_, reject) => setTimeout(() => reject(new Error("Save did not start")), 20_000)),
    ]);
    assert.equal(saveStatus, 200);
    assert.equal((await api(frame, prefix, "read", { id: created.id })).text, `${initial} alpha`);
    await editor.pressSequentially(" bravo");
    assert.equal(await editor.innerText(), `${initial} alpha bravo`);
    assert.equal((await api(frame, prefix, "read", { id: created.id })).text, `${initial} alpha`);
    await trial.stopHost();
    await page.unroute(routePattern, holdReply);
    releaseSave();
    await page.getByRole("button", { name: "Reconnect" }).waitFor({ timeout: 30_000 });
    assert.equal(await handle.evaluate((node) => node.hidden && node.inert), true);
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    await page.getByRole("button", { name: "Reconnect" }).click();
    const newPid = await trial.waitForHost();
    hostPids.add(newPid);
    assert.notEqual(newPid, oldPid);
    let saved;
    await until("save retry", async () => {
        try {
            saved = await api(frame, prefix, "read", { id: created.id });
            return saved.text === `${initial} alpha bravo`;
        } catch { return false; }
    }, 60_000);
    assert.equal(await frame.evaluate(() => window.__retentionSentinel), sentinel);
    assert.deepEqual((await api(frame, prefix, "conflicts", { id: created.id, state: "open", limit: 50 })).conflicts, []);
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    assert.equal((await api(frame, prefix, "read", { id: created.id })).text, `${initial} alpha bravo`);
    console.log("in-flight save passed: committed reply lost across restart, later edit saved once without conflicts");
} finally {
    releaseSave?.();
    try {
        const current = trial.hostPid();
        if (current !== undefined) hostPids.add(current);
        await trial.cleanup();
    } finally {
        provider.closeAllConnections();
        if (provider.listening) await new Promise((resolve, reject) => provider.close((error) => error ? reject(error) : resolve()));
        if (appProcess && (appProcess.exitCode === null && appProcess.signalCode === null || alive(appProcess.pid))) {
            throw new Error(`Trial app ${appProcess.pid} remains alive`);
        }
        for (const pid of hostPids) if (alive(pid)) throw new Error(`Trial host ${pid} remains alive`);
        console.log(`Trial app and ${hostPids.size} host(s) exited`);
    }
}
