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
const arrivals = [];
const occupiedPort = createServer((request, response) => {
    arrivals.push({ method: request.method, path: request.url });
    request.resume();
    response.writeHead(200, { "content-type": "text/plain" });
    response.end("ok");
});
occupiedPort.on("upgrade", (request, socket) => {
    arrivals.push({ method: request.method, path: request.url });
    socket.destroy();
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

async function prefixFor(frame) {
    let prefix;
    await until("Notes API", async () => {
        prefix = await frame.evaluate(() => performance.getEntriesByType("resource")
            .find((entry) => /\/discover$/.test(entry.name))?.name.replace(/discover$/, ""));
        return prefix !== undefined;
    });
    return prefix;
}

async function metrics(app) {
    return app.evaluate(({ app: electronApp }) => electronApp.getAppMetrics()
        .filter((item) => item.type === "Tab").map((item) => ({ pid: item.pid, memory: item.memory })));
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
    const selector = 'main[data-page="extension"] iframe.browser-frame:visible';
    const element = page.locator(selector).first();
    await element.waitFor({ timeout: 45_000 });
    const oldElement = await element.elementHandle();
    let oldFrame;
    await until("Notes frame", async () => {
        oldFrame = await oldElement.contentFrame();
        return oldFrame?.url().includes(path) === true;
    });
    await oldFrame.getByRole("button", { name: "New", exact: true }).waitFor({ timeout: 45_000 });
    const prefix = await prefixFor(oldFrame);
    const word = randomUUID().replaceAll("-", "");
    const title = `Crow ${word}`;
    const initial = `Crow ${word} keeps the treasure`;
    const created = await api(oldFrame, prefix, "create", { title, text: initial });
    await oldFrame.getByRole("button", { name: "Search notes" }).click();
    await page.getByRole("textbox", { name: "Command palette" }).fill(word);
    await page.getByRole("option").filter({ hasText: title }).first().click();
    const editor = oldFrame.frameLocator("iframe.notes-tab-editor").locator('.cm-content[contenteditable="true"]');
    await editor.getByText(initial).waitFor({ timeout: 30_000 });
    const sentinel = randomUUID();
    await oldFrame.evaluate((value) => {
        window.__retentionSentinel = value;
        const child = document.createElement("iframe");
        child.id = "request-probe-child";
        child.src = "about:blank";
        document.body.append(child);
    }, sentinel);
    const workerReady = await oldFrame.evaluate(async () => {
        try {
            const source = 'onmessage = async ({data}) => { try { await fetch(data); postMessage("sent"); } catch { postMessage("blocked"); } }';
            const worker = new Worker(URL.createObjectURL(new Blob([source], { type: "text/javascript" })));
            window.__requestProbeWorker = worker;
            return true;
        } catch { return false; }
    });
    const connected = await metrics(app);
    const oldOrigin = new URL(oldFrame.url()).origin;
    const oldPort = Number(new URL(oldOrigin).port);
    assert.equal(new URL(oldOrigin).hostname, "127.0.0.1");
    await editor.click();
    await editor.press(process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End");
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
    await editor.pressSequentially(" unsaved words");
    assert.equal(await editor.innerText(), `${initial} unsaved words`);
    assert.equal((await api(oldFrame, prefix, "read", { id: created.id })).text, initial);
    await trial.stopHost();
    await page.getByRole("button", { name: "Reconnect" }).waitFor({ timeout: 30_000 });
    assert.equal(await oldElement.evaluate((node) => node.hidden && node.inert), true);
    await new Promise((resolve, reject) => {
        occupiedPort.once("error", reject);
        occupiedPort.listen(oldPort, "127.0.0.1", resolve);
    });
    assert.equal(await (await fetch(`${oldOrigin}/control`)).text(), "ok");
    arrivals.length = 0;
    const attempts = await oldFrame.evaluate(async ({ origin, workerReady }) => {
        const checkFetch = async (target, url) => {
            try {
                await target.fetch(url, { method: "POST", body: "draft", signal: AbortSignal.timeout(3_000) });
                return "sent";
            } catch { return "blocked"; }
        };
        const xhr = new Promise((resolve) => {
            const request = new XMLHttpRequest();
            request.open("POST", `${origin}/__offline_xhr`);
            request.onload = () => resolve("sent");
            request.onerror = () => resolve("blocked");
            request.timeout = 3_000;
            request.ontimeout = () => resolve("timeout");
            request.send("draft");
        });
        const image = new Promise((resolve) => {
            const item = new Image();
            item.onload = () => resolve("sent");
            item.onerror = () => resolve("blocked");
            item.src = `${origin}/__offline_image`;
        });
        const websocket = new Promise((resolve) => {
            const socket = new WebSocket(origin.replace("http:", "ws:") + "/__offline_socket");
            socket.onopen = () => { socket.close(); resolve("sent"); };
            socket.onerror = () => resolve("blocked");
        });
        const nested = document.querySelector("#request-probe-child").contentWindow;
        const worker = workerReady ? new Promise((resolve) => {
            window.__requestProbeWorker.onmessage = (event) => resolve(event.data);
            window.__requestProbeWorker.postMessage(`${origin}/__offline_worker`);
            setTimeout(() => resolve("timeout"), 3_000);
        }) : Promise.resolve("unavailable");
        return Promise.all([
            checkFetch(window, `${origin}/__offline_fetch`),
            checkFetch(nested, `${origin}/__offline_nested`),
            xhr, image, websocket, worker,
        ]);
    }, { origin: oldOrigin, workerReady });
    assert.ok(!attempts.includes("sent"), `offline request escaped the gate: ${attempts.join(", ")}`);
    await new Promise((resolve) => setTimeout(resolve, 3_200));
    assert.deepEqual(arrivals, [], "offline frame sent requests after loss was detected");
    const offline = await metrics(app);
    await page.getByRole("button", { name: "Reconnect" }).click();
    const newPid = await trial.waitForHost();
    hostPids.add(newPid);
    assert.notEqual(newPid, oldPid);
    await until("old frame dropped", async () => oldFrame.isDetached(), 45_000);
    await element.waitFor({ timeout: 45_000 });
    let fresh;
    await until("replacement frame", async () => {
        const handle = await element.elementHandle();
        fresh = await handle?.contentFrame();
        return fresh !== undefined && fresh !== null && fresh.url().includes(path) && new URL(fresh.url()).origin !== oldOrigin;
    }, 45_000);
    assert.equal(await fresh.evaluate(() => window.__retentionSentinel), undefined);
    await fresh.getByRole("button", { name: "New", exact: true }).waitFor({ timeout: 45_000 });
    const newPrefix = await prefixFor(fresh);
    assert.equal((await api(fresh, newPrefix, "read", { id: created.id })).text, initial);
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    assert.deepEqual(arrivals, [], "old frame sent requests after the origin changed");
    const dropped = await metrics(app);
    assert.ok(dropped.length <= connected.length, "an extra renderer remained after the old page was dropped");
    console.log(JSON.stringify({ connected, offline, dropped, attempts, workerReady, oldOrigin, newOrigin: new URL(fresh.url()).origin }));
    console.log("changed-port passed: blocked offline requests, dropped the old frame, and kept the new page on its own origin");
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
        for (const server of [occupiedPort, provider]) {
            server.closeAllConnections();
            if (server.listening) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
        }
    }
}
