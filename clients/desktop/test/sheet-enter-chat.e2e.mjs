// Enter in two confirmations over a chat: closing a file with unsaved changes (Enter saves) and
// closing a chat with a background command (Cancel has focus, so Enter keeps the chat and the command).
// Results are read from disk and the process.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { isToolApprovalUiRequestUpdate } from "../../../src/engine/protocol.ts";
import { createAgentThroughHost } from "../../../src/host/agent-start-client.ts";
import { listAgentsThroughHost } from "../../../src/host/agent-list-client.ts";
import { attachAgent } from "../../../src/host/attached-client.ts";
import { HOST_CAPABILITY_AGENT_ATTACHMENT_RELEASE } from "../../../src/host/capabilities.ts";
import { configureFauxHome, streamChunk, until } from "./faux-home.mjs";
import { MODIFIER, press, startTrial } from "./trial.mjs";

const trial = startTrial();
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const pidFile = join(trial.trialRoot, "crow.pid");
const prompt = "Start the crow trial command";
const provider = createServer((request, response) => {
    if (request.method === "GET" && request.url.endsWith("/models")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: [{ id: "crow-0" }] }));
        return;
    }
    let raw = "";
    request.on("data", (part) => { raw += part; });
    request.on("end", () => {
        const body = JSON.parse(raw);
        const last = body.messages?.at(-1);
        response.writeHead(200, { "content-type": "text/event-stream" });
        if (last?.role === "user" && JSON.stringify(last.content).includes(prompt)) {
            const call = {
                index: 0,
                id: "crow-command",
                type: "function",
                function: {
                    name: "bash",
                    arguments: JSON.stringify({ command: `echo $$ > '${pidFile}'; exec sleep 600`, yield_after: 0 }),
                },
            };
            response.write(streamChunk(body.model, { role: "assistant", tool_calls: [call] }, "tool_calls"));
        } else {
            response.write(streamChunk(body.model, { role: "assistant", content: "The crow is ready." }, "stop"));
        }
        response.end("data: [DONE]\n\n");
    });
});

const alive = (pid) => {
    try { process.kill(pid, 0); return true; } catch { return false; }
};
const socket = join(trial.home, "runtime", "host.sock");
let pid;
let host;
let hostExited;
let failed = false;

const folder = join(trial.trialRoot, "nest");
async function seed() {
    const agent = await createAgentThroughHost(socket, folder);
    const client = await attachAgent({
        socketPath: socket,
        agentId: agent.id,
        interactive: true,
        clientId: "desktop-sheet-enter-trial",
        requestedCapabilities: [HOST_CAPABILITY_AGENT_ATTACHMENT_RELEASE],
    });
    try {
        await client.receive(AbortSignal.timeout(10_000));
        await client.send({ type: "prompt", content: prompt });
        for (;;) {
            const update = await client.receive(AbortSignal.timeout(10_000));
            if (update.type === "ui_request" && isToolApprovalUiRequestUpdate(update)) {
                await client.send({ type: "ui_response", requestId: update.requestId, response: { type: "tool_approval", decision: "allow_once" } });
            }
            if (update.type === "turn_finished") break;
        }
        await until("the background process", () => existsSync(pidFile));
        pid = Number(readFileSync(pidFile, "utf8").trim());
        if (!Number.isInteger(pid) || pid <= 1 || !alive(pid)) throw new Error("The background process did not start.");
        const release = await client.release("keep_running");
        if (release.outcome !== "detached") throw new Error(`Unexpected release: ${release.outcome}`);
        let row;
        await until("the background command to be counted", async () => {
            row = (await listAgentsThroughHost(socket)).find((entry) => entry.id === agent.id);
            return row?.background_commands === 1;
        });
        return row;
    } finally {
        client.close();
    }
}

async function attach(page, agent) {
    await page.getByRole("button", { name: new RegExp(`${agent.name}|${prompt}`) }).first().click({ timeout: 20_000 });
    await page.getByText(prompt, { exact: true }).first().waitFor({ timeout: 20_000 });
    await until("the open conversation", async () =>
        await page.locator(`[data-session="${agent.id}"][data-phase="attached"]`).count() > 0);
}

const focusOwner = () => page.evaluate(() => {
    const element = document.activeElement;
    return element === null ? "nothing" : `${element.tagName.toLowerCase()} "${element.textContent?.trim().slice(0, 40)}" (${element.getAttribute("aria-label") ?? element.className})`;
});
const report = (label, text) => console.log(`sheet enter chat e2e: ${label}: ${text}`);
let page;

try {
    await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
    configureFauxHome(trial.home, provider.address().port, "auto");
    host = spawn(process.execPath, [join(repoRoot, "clients/host/main.ts"), "--single-process"], {
        cwd: repoRoot,
        env: {
            ...process.env,
            HOME: trial.userHome,
            VERA_HOME: trial.home,
            VERA_DEV_INSTANCE: `${basename(repoRoot)} e2e`,
            VERA_SOURCE_CHECKOUT: repoRoot,
        },
        stdio: "ignore",
    });
    hostExited = new Promise((resolveExit) => {
        host.once("exit", resolveExit);
        host.once("error", resolveExit);
    });
    await trial.waitForHost();
    mkdirSync(folder, { recursive: true });
    const file = join(folder, "crow-report.txt");
    writeFileSync(file, "A crow report.\n");
    const agent = await seed();
    const app = await trial.launch();
    page = await app.firstWindow();
    await page.waitForSelector(".app", { timeout: 45_000 });

    // A file with unsaved changes.
    await attach(page, agent);
    await press(app, "B", [MODIFIER, "alt"]);
    await page.locator('[data-location="rightPane"] [data-pane-tile="core.files"]').click();
    await page.locator(".vera-file-tree").getByRole("treeitem", { name: /crow-report\.txt/ }).click();
    await page.locator(".files-code [data-line]", { hasText: "A crow report." }).waitFor();
    await page.locator(".file-edit-tools .session-button", { hasText: "Edit" }).click();
    await page.locator(".files-edit [contenteditable], .files-edit .cm-content, .files-edit textarea").first().click();
    await page.keyboard.press("Meta+ArrowDown");
    await page.keyboard.type("Second line.");
    const dirtyDot = page.locator(".file-tab-dirty");
    await dirtyDot.waitFor({ timeout: 10_000 });
    const closeSheet = page.locator('.session-sheet-foot').filter({ hasText: "Discard" });
    const closeFile = () => page.getByRole("button", { name: "Close crow-report.txt" }).click();
    await closeFile();
    await closeSheet.waitFor({ timeout: 10_000 });
    const saveOpen = await focusOwner();
    report("unsaved file", `focus on open is ${saveOpen}`);
    await page.keyboard.press("Escape");
    if (await closeSheet.count() > 0) await closeSheet.getByRole("button", { name: "Cancel" }).click();
    await closeSheet.waitFor({ state: "detached", timeout: 10_000 });
    await page.keyboard.press("Enter");
    await page.waitForTimeout(800);
    if (readFileSync(file, "utf8") !== "A crow report.\n") throw new Error("Enter after Cancel changed the file on disk");
    if (await dirtyDot.count() !== 1) throw new Error("The tab lost its unsaved mark after Cancel");
    await closeFile();
    await closeSheet.waitFor({ timeout: 10_000 });
    await page.keyboard.press("Enter");
    await closeSheet.waitFor({ state: "detached", timeout: 10_000 });
    await until("the saved text on disk", () => readFileSync(file, "utf8").includes("Second line."));
    report("unsaved file", `one Enter saved and closed; disk now ${JSON.stringify(readFileSync(file, "utf8"))}`);

    // A chat with a background command.
    const stopSheet = page.locator('[data-overlay="close-background-commands"], [data-overlay*="background"]');
    await press(app, "k", [MODIFIER]);
    await page.keyboard.type("Close Session");
    await page.keyboard.press("Enter");
    await stopSheet.first().waitFor({ timeout: 10_000 });
    const stopOpen = await focusOwner();
    report("background command", `focus on open is ${stopOpen}`);
    if (!stopOpen.startsWith('button "Cancel"')) throw new Error(`Expected focus on Cancel, found ${stopOpen}`);
    await page.keyboard.press("Enter");
    await stopSheet.first().waitFor({ state: "detached", timeout: 10_000 });
    await page.waitForTimeout(800);
    if (!alive(pid)) throw new Error("Enter stopped the command");
    if (await page.locator(`[data-session="${agent.id}"][data-phase="attached"]`).count() === 0) throw new Error("Enter closed the chat");
    await press(app, "k", [MODIFIER]);
    await page.keyboard.type("Close Session");
    await page.keyboard.press("Enter");
    await stopSheet.first().waitFor({ timeout: 10_000 });
    await stopSheet.first().getByRole("button", { name: "Stop and close" }).click();
    await until("the command to stop", () => !alive(pid));
    await until("the chat to close", async () => await page.locator(`[data-session="${agent.id}"][data-phase="attached"]`).count() === 0);
    report("background command", "Enter kept the chat and the command; Stop and close ended both");
    console.log("sheet enter chat e2e passed");
} catch (error) {
    failed = true;
    console.error(error);
    if (page !== undefined) console.error("Page text:", await page.locator(".app").first().innerText().catch(() => "unreadable"));
} finally {
    try {
        await trial.cleanup();
        if (hostExited !== undefined) await hostExited;
    } catch (error) {
        failed = true;
        console.error(`Trial retained at ${trial.trialRoot}:`, error);
    }
    provider.closeAllConnections();
    await new Promise((resolve) => provider.close(resolve));
    if (pid !== undefined && alive(pid)) {
        try { process.kill(pid, "SIGKILL"); } catch {}
        failed = true;
        console.error(`Trial cleanup left process ${pid} running.`);
    }
}
process.exit(failed ? 1 : 0);
