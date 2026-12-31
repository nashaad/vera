// Pages test for the desktop shell. Run with: node clients/desktop/test/pages.e2e.mjs
// One session says a rare word; Search finds it, Work shows a slow turn finishing
// while another page is open, the Workspace page counts the folder's sessions,
// Devices describes this machine, Plugins lists what the folder loads,
// and the command palette and shortcuts sheet open from their keys.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

import { configureFauxHome, streamChunk, until } from "./faux-home.mjs";
import { setSidebarGrouping } from "./sidebar.mjs";
import { COUNT_PROCESSES, startTrial } from "./trial.mjs";
import { openPermissionMenu } from "./add-menu.mjs";

const RARE = "Quillfeather";
const REPLY = `The heron counts ${RARE} stones by the reef.`;
// Sessions refresh every few seconds, so the slow turn outlasts several refreshes.
const SLOW_CHUNKS = 30;
const SLOW_CHUNK_MS = 300;

function lastUserText(body) {
    const user = [...(body.messages ?? [])].reverse().find((message) => message.role === "user");
    return JSON.stringify(user?.content ?? "");
}

const provider = createServer((request, response) => {
    if (request.method === "GET" && request.url.endsWith("/models")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: [{ id: "crow-0" }] }));
        return;
    }
    let raw = "";
    request.on("data", (part) => { raw += part; });
    request.on("end", async () => {
        const body = JSON.parse(raw);
        const slow = lastUserText(body).includes("SLOW");
        if (body.stream === false) {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify({
                id: "reply",
                model: body.model,
                choices: [{ index: 0, message: { role: "assistant", content: "Heron notes" }, finish_reason: "stop" }],
                usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
            }));
            return;
        }
        response.writeHead(200, { "content-type": "text/event-stream" });
        let closed = false;
        response.on("close", () => { closed = true; });
        const parts = slow ? Array.from({ length: SLOW_CHUNKS }, () => " tide") : REPLY.split(/(?= )/);
        for (const part of parts) {
            if (closed) return;
            response.write(streamChunk(body.model, { content: part }));
            await new Promise((resolve) => setTimeout(resolve, slow ? SLOW_CHUNK_MS : 20));
        }
        if (closed) return;
        response.write(streamChunk(body.model, {}, "stop"));
        response.end("data: [DONE]\n\n");
    });
});

const trial = startTrial();
let failed = false;
let page;

async function press(app, key, modifiers) {
    await app.evaluate(({ BrowserWindow }, { key, modifiers }) => {
        const contents = BrowserWindow.getAllWindows()[0].webContents;
        contents.sendInputEvent({ type: "keyDown", keyCode: key, modifiers });
        contents.sendInputEvent({ type: "keyUp", keyCode: key, modifiers });
    }, { key, modifiers });
}

async function openPage(kind) {
    await page.locator(`[data-page="${kind}"]`).first().click();
    await page.waitForSelector(`main[data-page="${kind}"]`, { timeout: 10_000 });
}

try {
    await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
    configureFauxHome(trial.home, provider.address().port, "auto");
    // Work waits for a second session under Auto; this run has one.
    trial.writeFlags({ work: "on" });
    const folder = join(trial.home, "..", "nest");
    mkdirSync(folder, { recursive: true });
    // Enough folder and home skills that each section shows six rows and its own See-more line.
    for (let index = 1; index <= 8; index += 1) {
        const name = `nest-skill-${index}`;
        const skillFolder = join(folder, ".vera", "skills", name);
        mkdirSync(skillFolder, { recursive: true });
        writeFileSync(join(skillFolder, "SKILL.md"), `---\nname: ${name}\ndescription: Checks nest part ${index}\n---\nCount the eggs.\n`);
    }
    for (let index = 1; index <= 7; index += 1) {
        const name = `home-skill-${index}`;
        const skillFolder = join(trial.home, "skills", name);
        mkdirSync(skillFolder, { recursive: true });
        writeFileSync(join(skillFolder, "SKILL.md"), `---\nname: ${name}\ndescription: Checks home part ${index}\n---\nCount the stones.\n`);
    }
    const pluginSource = join(trial.trialRoot, "plugin-source");
    mkdirSync(join(pluginSource, "skills", "sail"), { recursive: true });
    mkdirSync(join(pluginSource, "dev.vera", "agents"), { recursive: true });
    writeFileSync(join(pluginSource, "plugin.json"), JSON.stringify({
        $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
        name: "crow-pack",
        version: "1.0.0",
    }));
    writeFileSync(join(pluginSource, "skills", "sail", "SKILL.md"), "---\nname: sail\ndescription: Sail the reef\n---\nSail.\n");
    writeFileSync(join(pluginSource, "dev.vera", "agents", "captain.md"), "---\ndescription: Navigate\n---\nNavigate.\n");
    execFileSync("bun", ["-e", 'import { installPlugin } from "./src/plugins/manager.ts"; installPlugin(process.argv[1]);', pluginSource], {
        env: { ...process.env, VERA_HOME: trial.home },
    });
    const offSource = join(trial.trialRoot, "off-source");
    mkdirSync(join(offSource, "skills", "rest"), { recursive: true });
    writeFileSync(join(offSource, "plugin.json"), JSON.stringify({
        $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
        name: "off-pack",
        version: "1.0.0",
    }));
    writeFileSync(join(offSource, "skills", "rest", "SKILL.md"), "---\nname: rest\ndescription: Rest at the reef\n---\nRest.\n");
    execFileSync("bun", ["-e", 'import { installPlugin, setPluginEnabled } from "./src/plugins/manager.ts"; installPlugin(process.argv[1]); setPluginEnabled("off-pack", false);', offSource], {
        env: { ...process.env, VERA_HOME: trial.home },
    });
    const installSource = join(trial.trialRoot, "install-source");
    mkdirSync(join(installSource, "skills", "map"), { recursive: true });
    mkdirSync(join(installSource, "dev.vera", "agents"), { recursive: true });
    writeFileSync(join(installSource, "plugin.json"), JSON.stringify({
        $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
        name: "gull-pack",
        version: "1.0.0",
        description: "Charts for the crew",
        commands: ["ignored"],
    }));
    writeFileSync(join(installSource, "skills", "map", "SKILL.md"), "---\nname: map\ndescription: >\n  Map the reef\n---\nMap.\n");
    writeFileSync(join(installSource, "dev.vera", "agents", "mate.md"), "---\ndescription: >\n  Chart the reef\ntools: [read]\n---\nChart.\n");
    writeFileSync(join(installSource, "mcp.json"), JSON.stringify({
        $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
        mcpServers: { charts: { type: "stdio", command: "node" } },
    }));
    const invalidSource = join(trial.trialRoot, "invalid-plugin");
    mkdirSync(invalidSource, { recursive: true });
    writeFileSync(join(invalidSource, "plugin.json"), "not json");
    const shots = join(process.cwd(), ".agent-notes", "plugins-task", "out");
    mkdirSync(shots, { recursive: true });

    // The desktop runs the CLI through this script, which notes the process of each search.
    const searchLog = join(trial.trialRoot, "search-processes");
    const loggingBun = join(trial.trialRoot, "logging-bun");
    const bun = process.env.VERA_DESKTOP_BUN || execFileSync("which", ["bun"], { encoding: "utf8" }).trim();
    writeFileSync(loggingBun, `#!/bin/sh\ncase "$*" in *session-search*) echo $$ >> "${searchLog}";; esac\nexec "${bun}" "$@"\n`, { mode: 0o755 });
    const searchProcessIds = () => existsSync(searchLog) ? readFileSync(searchLog, "utf8").trim().split("\n").map(Number) : [];
    const isRunning = (pid) => {
        try {
            return process.kill(pid, 0);
        } catch {
            return false;
        }
    };

    const app = await trial.launch({ args: COUNT_PROCESSES, env: { VERA_DESKTOP_BUN: loggingBun } });
    // The Plugins page also reads who needs a sign-in in this process, so previews and installs are counted by their task.
    await app.evaluate(({ utilityProcess }) => {
        const fork = utilityProcess.fork.bind(utilityProcess);
        globalThis.installRequests = 0;
        utilityProcess.fork = (modulePath, args, options) => {
            const child = fork(modulePath, args, options);
            if (options?.serviceName !== "Vera Plugin Install") return child;
            const post = child.postMessage.bind(child);
            child.postMessage = (message) => {
                if (["preview", "install"].includes(message.task?.kind)) globalThis.installRequests += 1;
                post(message);
            };
            return child;
        };
    });
    const installProcesses = () => app.evaluate(({ app }) => ({
        started: globalThis.installRequests,
        running: app.getAppMetrics().filter((metric) => metric.name === "Vera Plugin Install").length,
    }));
    const installProcessGone = (started) => until("the plugin install process to stop", async () => {
        const processes = await installProcesses();
        return processes.started === started && processes.running === 0;
    });
    if ((await installProcesses()).started !== 0) throw new Error("Plugin install started at launch.");
    await app.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, folder);

    page = await app.firstWindow();
    await page.waitForSelector(".app[data-sessions=\"0\"]", { timeout: 45_000 });
    await setSidebarGrouping(page, "folder");
    await trial.waitForHost();

    await page.getByRole("button", { name: /No folder/ }).click();
    await page.getByRole("menuitem", { name: /Open folder/ }).click();
    await page.waitForSelector(".context-chips .chip-label:text-is(\"nest\")");
    const input = page.locator(".composer-input:visible");
    const send = page.locator(".send-button:visible");
    await input.fill("Tell me about herons");
    await input.press("Enter");
    await page.waitForSelector("[data-session][data-phase=\"attached\"]", { timeout: 45_000 });
    await page.waitForSelector(`text=${REPLY}`, { timeout: 45_000 });
    await until("the turn to end", async () => (await send.getAttribute("data-mode")) === "send");

    // Search finds the session by what was said in it, and marks the word. Each query runs in its own process.
    if (searchProcessIds().length !== 0) throw new Error("A search process started before a search.");
    await openPage("search");
    await page.locator("input[aria-label=\"Search sessions\"]").fill(RARE.toLowerCase());
    const hit = page.locator(".list-row[data-session]").first();
    await hit.waitFor({ timeout: 15_000 });
    const marked = await hit.locator(".search-mark").first().innerText();
    if (marked !== RARE) throw new Error(`Search marked ${marked}`);
    await page.locator("input[aria-label=\"Search sessions\"]").fill("albatross");
    await page.locator(".empty-state-title", { hasText: "No matches" }).waitFor({ timeout: 15_000 });
    await until("the search processes to stop", async () => !searchProcessIds().some(isRunning));
    const searched = searchProcessIds().length;
    if (searched !== 2) throw new Error(`Two queries started ${searched} search processes.`);
    await page.locator("input[aria-label=\"Search sessions\"]").fill(RARE);
    await hit.click();
    await page.waitForSelector(`text=${REPLY}`, { timeout: 15_000 });

    // A slow turn runs while Work is open, then lands in Finished since nobody looked.
    await input.fill("SLOW tide");
    await input.press("Enter");
    await until("the slow turn to start", async () => (await send.getAttribute("data-mode")) !== "send");
    await openPage("work");
    await page.locator("section[data-bucket=\"running\"]").locator(".list-row").first().waitFor({ timeout: 15_000 });
    await page.locator("section[data-bucket=\"finished\"]").locator(".list-row").first()
        .waitFor({ timeout: 30_000 });

    // The sidebar group title opens the folder's Workspace page.
    await page.locator(".group-title", { hasText: "nest" }).first().click();
    await page.waitForSelector("main[data-page=\"workspace\"]", { timeout: 10_000 });
    const sessions = await page.locator(".stat", { hasText: "Sessions" }).locator(".stat-value").innerText();
    if (sessions.trim() !== "1") throw new Error(`Workspace counted ${sessions} sessions`);
    await page.getByRole("button", { name: "New chat here" }).click();
    await page.waitForSelector(".context-chips:visible .chip-label:text-is(\"nest\")", { timeout: 10_000 });

    // Devices describes this machine and nothing else.
    await openPage("devices");
    await page.locator(".list-row-title", { hasText: "This Mac" }).click();
    await page.locator(".device-state", { hasText: "Connected" }).waitFor({ timeout: 10_000 });

    // Plugins reads the folder from the host and stacks what it finds by where it loads.
    await openPage("customize");
    await page.locator(".plugin-section").first().waitFor({ timeout: 20_000 });
    const tabs = await page.locator(".plugins-tabs").getByRole("tab").allInnerTexts();
    if (tabs.join(",") !== "Plugins,Skills") throw new Error(`Plugin tabs: ${tabs}`);
    const originalSize = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize());
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(800, 700));
    for (const selector of ['.plugins-head', '.plugins-tabs', 'main[data-page="customize"]']) {
        const dimensions = await page.locator(selector).evaluate((element) => ({ scroll: element.scrollWidth, client: element.clientWidth }));
        if (dimensions.scroll > dimensions.client) throw new Error(`${selector} overflows: ${JSON.stringify(dimensions)}`);
    }
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size), originalSize);
    const add = page.locator("[data-plugins-add]");
    await add.click();
    const addItems = await page.getByRole("menuitem").allInnerTexts();
    if (addItems.length !== 2 || !addItems[0].startsWith("Install a plugin…") || !addItems[1].startsWith("Create a skill")) throw new Error(`Add items: ${addItems}`);
    await page.keyboard.press("Escape");
    await page.locator(".plugins-tabs").getByRole("tab", { name: "Skills" }).click();
    const openFolderSkills = async () => {
        await page.locator("[data-plugins-folder]").click();
        await page.getByRole("menuitem", { name: "Open skills folder" }).click();
    };
    await app.evaluate(({ shell }) => {
        globalThis.skillsOpenPaths = [];
        globalThis.originalOpenPath = shell.openPath;
        shell.openPath = async (path) => { globalThis.skillsOpenPaths.push(path); return ""; };
    });
    const forgedHome = await page.evaluate((workspace) => window.veraDesktop.openSkillsFolder("home", workspace), folder);
    if (!forgedHome) throw new Error("The active home skills folder did not open.");
    const invalidWorkspace = await page.evaluate(() => window.veraDesktop.openSkillsFolder("folder", "relative"));
    if (invalidWorkspace) throw new Error("A relative skills workspace was accepted.");
    await openFolderSkills();
    await until("the project skills folder to open", async () => (await app.evaluate(() => globalThis.skillsOpenPaths)).length === 2);
    const openedSkills = await app.evaluate(() => globalThis.skillsOpenPaths);
    const expectedSkills = [join(trial.home, "skills"), join(folder, ".vera", "skills")];
    if (openedSkills.map((path) => realpathSync(path)).join(",") !== expectedSkills.map((path) => realpathSync(path)).join(",")) throw new Error(`Opened skills folders: ${openedSkills}`);
    await app.evaluate(({ shell }) => { shell.openPath = async () => "Could not open"; });
    await openFolderSkills();
    await page.locator('.toast[data-tone="danger"]', { hasText: "The skills folder could not be opened." }).waitFor({ timeout: 5_000 });
    await app.evaluate(({ shell }) => { shell.openPath = globalThis.originalOpenPath; });
    const reload = page.getByRole("button", { name: "Reload", exact: true });
    if (await reload.count() !== 1 || await reload.getAttribute("title") !== "Reload" || (await reload.innerText()).trim() !== "") {
        throw new Error("Reload is not an accessible icon-only button");
    }
    const sections = await page.locator(".plugin-section").evaluateAll((blocks) => blocks.map((block) => block.getAttribute("data-section")));
    if (sections.join(",") !== "yours,folder,included") throw new Error(`Skills stacks the sections ${sections.join(", ")}`);
    const folderSection = page.locator(".plugin-section[data-section=\"folder\"]");
    const homeSection = page.locator(".plugin-section[data-section=\"yours\"]");
    const builtinSection = page.locator(".plugin-section[data-section=\"included\"]");
    const picker = (await folderSection.locator("[data-plugins-folder]").innerText()).trim();
    if (picker !== "nest") throw new Error(`The folder picker says ${picker}`);
    await folderSection.locator(".plugin-row[data-name=\"nest-skill-1\"]").waitFor({ timeout: 10_000 });

    // A section over six rows shows six, and its heading arrow opens only that section.
    const rowCount = async (section) => section.locator(".plugin-row").count();
    if (await rowCount(folderSection) !== 6 || await rowCount(homeSection) !== 6) {
        throw new Error(`The sections show ${await rowCount(folderSection)} and ${await rowCount(homeSection)} rows`);
    }
    await folderSection.locator(".plugin-section-more").click();
    await until("the rest of the folder rows", async () => await rowCount(folderSection) === 8);
    if (await rowCount(homeSection) !== 6) throw new Error("The folder arrow opened rows in Yours.");
    await homeSection.locator(".plugin-section-more").click();
    await until("the rest of the home rows", async () => await rowCount(homeSection) === 8);
    const sail = homeSection.locator('.plugin-row[data-name="sail"]');
    await sail.locator(".plugin-row-main").click();
    const pluginSkillSheet = page.locator('[data-overlay="plugin-detail"]');
    if (!(await pluginSkillSheet.locator(".plugin-sheet-meta").innerText()).includes("From crow-pack")) throw new Error("The plugin skill sheet lost its origin.");
    await pluginSkillSheet.locator("[data-plugin-menu]").click();
    if (await page.getByRole("menuitem", { name: "Open in editor" }).count() !== 0) throw new Error("A plugin skill offers editing.");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await pluginSkillSheet.waitFor({ state: "detached", timeout: 5_000 });

    // Search filters every section and says so when nothing matches.
    const search = page.locator("input[aria-label=\"Search skills\"]");
    await search.fill("skill-7");
    await until("the search to keep both matching sections", async () => (await page.locator(".plugin-section").count()) === 2);
    if (await builtinSection.count() !== 0) throw new Error("Included with Vera stayed while it had no match.");
    await search.fill("vera-help");
    await builtinSection.locator(".plugin-row[data-name=\"vera-help\"]").waitFor({ timeout: 10_000 });
    await search.fill("albatross");
    await page.locator("[data-plugin-no-match]").waitFor({ timeout: 10_000 });
    if ((await page.locator("[data-plugin-no-match]").innerText()).trim() !== "Nothing matches “albatross”") {
        throw new Error(`The no-match line says ${await page.locator("[data-plugin-no-match]").innerText()}`);
    }
    if (await page.locator(".plugin-section").count() !== 0) throw new Error("A section stayed while nothing matched.");
    await search.fill("sail");
    await homeSection.locator('.plugin-row[data-name="sail"]').waitFor({ timeout: 10_000 });
    await page.screenshot({ path: join(shots, "round7-skills.png") });
    await search.fill("");

    await page.locator(".plugins-tabs").getByRole("tab", { name: "Plugins" }).click();
    const pluginRow = page.locator('.plugin-row[data-kind="plugins"][data-name="crow-pack"]');
    await pluginRow.waitFor({ timeout: 10_000 });
    await page.locator('.plugin-row[data-name="off-pack"] .plugin-row-off', { hasText: "Off" }).waitFor({ timeout: 10_000 });
    await page.screenshot({ path: join(shots, "round7-plugins.png") });
    await pluginRow.locator(".plugin-row-main").click();
    const packageSheet = page.locator('[data-overlay="plugin-detail"]');
    await packageSheet.waitFor({ timeout: 5_000 });
    for (const expected of ["Sail", "Captain", "Location", "Includes", "Turn off", "Remove"]) {
        if (!(await packageSheet.innerText()).includes(expected)) throw new Error(`The plugin sheet is missing ${expected}.`);
    }
    const state = (await packageSheet.locator(".plugin-sheet-meta").innerText()).trim();
    if (state !== "On") throw new Error(`The plugin sheet state says ${state}`);
    if (await packageSheet.locator('[role="switch"], [data-plugin-try], [data-plugin-tab]').count() !== 0) throw new Error("The plugin sheet offers a switch or file tab.");
    await page.screenshot({ path: join(shots, "round7-plugin-sheet.png") });
    await packageSheet.locator("[data-plugin-menu]").click();
    const packageMenu = await page.locator('[role="menu"] .menu-item').allInnerTexts();
    if (packageMenu.length !== 2 || !packageMenu.includes("Copy path") || !packageMenu.includes(process.platform === "darwin" ? "Show in Finder" : "Open folder")) throw new Error(`Plugin menu: ${packageMenu}`);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await packageSheet.waitFor({ state: "detached", timeout: 5_000 });

    const setEnabled = (enabled) => execFileSync("bun", ["-e", 'import { setPluginEnabled } from "./src/plugins/manager.ts"; setPluginEnabled("crow-pack", process.argv[1] === "true");', String(enabled)], {
        env: { ...process.env, VERA_HOME: trial.home },
    });
    setEnabled(false);
    await page.getByRole("button", { name: "Reload", exact: true }).click();
    await pluginRow.locator(".plugin-row-off", { hasText: "Off" }).waitFor({ timeout: 15_000 });
    setEnabled(true);
    await page.getByRole("button", { name: "Reload", exact: true }).click();
    await until("the plugin to turn back on", async () => await pluginRow.count() === 1 && await pluginRow.locator(".plugin-row-off").count() === 0);

    // A picker cancellation and a refused token do not start a task or change the home.
    const registry = join(trial.home, "machine", "plugins.json");
    const beforeInstall = readFileSync(registry, "utf8");
    await app.evaluate(({ dialog }) => { dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] }); });
    await add.click();
    await page.getByRole("menuitem", { name: /Install a plugin…/ }).click();
    await until("the picker cancellation", async () => (await add.isEnabled()));
    const forged = await page.evaluate(() => window.veraDesktop.installPlugin("00000000-0000-0000-0000-000000000000"));
    if (forged.ok || (await installProcesses()).started !== 0 || readFileSync(registry, "utf8") !== beforeInstall) throw new Error("A cancelled or forged install changed the home.");

    // An invalid folder is refused without changing the home.
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, invalidSource);
    await add.click();
    await page.getByRole("menuitem", { name: /Install a plugin…/ }).click();
    const refused = page.locator('[data-overlay="plugin-install-refused"]');
    await refused.waitFor({ timeout: 20_000 });
    if (!(await refused.locator('[role="alert"]').innerText()).includes("plugin.json")) throw new Error("The refusal did not show its reason.");
    if (await refused.getByRole("button", { name: "Install", exact: true }).count() !== 0) throw new Error("The refused preview offers Install.");
    await refused.locator(".session-sheet-foot").getByRole("button", { name: "Close", exact: true }).click();
    await refused.waitFor({ state: "detached", timeout: 5_000 });
    await installProcessGone(1);
    if (readFileSync(registry, "utf8") !== beforeInstall) throw new Error("A refused preview changed the home.");

    // Each real preview/install gets one short-lived utility process, never an idle one.
    await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }); }, installSource);
    const previewStarted = Date.now();
    await add.click();
    await page.getByRole("menuitem", { name: /Install a plugin…/ }).click();
    const preview = page.locator('[data-overlay="plugin-install"]');
    await preview.waitFor({ timeout: 20_000 });
    const previewMs = Date.now() - previewStarted;
    for (const expected of ["Install Gull Pack", "MCP status", "ignored", "Vera reconnects once running chats finish."]) {
        if (!(await preview.innerText()).includes(expected)) throw new Error(`The install preview is missing ${expected}.`);
    }
    for (const [label, expected] of [["Version", "1.0.0"], ["Skills", "map"], ["Agents", "mate"], ["MCP servers", "Charts (stdio)"]]) {
        const value = preview.locator(".plugin-facts dt", { hasText: label }).locator("xpath=following-sibling::dd[1]");
        if (!(await value.innerText()).includes(expected)) throw new Error(`The ${label} preview is missing ${expected}.`);
    }
    if (await preview.locator(".plugin-note", { hasText: "Warning:" }).count() !== 0) throw new Error("The installer could not read a valid plugin component.");
    if (readFileSync(registry, "utf8") !== beforeInstall || existsSync(join(trial.home, "plugins", "gull-pack"))) throw new Error("The preview wrote to the home.");
    await installProcessGone(2);
    await page.screenshot({ path: join(shots, "round7-install-preview.png") });
    await preview.getByRole("button", { name: "Cancel", exact: true }).click();
    await preview.waitFor({ state: "detached", timeout: 5_000 });
    if (readFileSync(registry, "utf8") !== beforeInstall || existsSync(join(trial.home, "plugins", "gull-pack"))) throw new Error("Cancelling the preview changed the home.");
    await add.click();
    await page.getByRole("menuitem", { name: /Install a plugin…/ }).click();
    await preview.waitFor({ timeout: 20_000 });
    await installProcessGone(3);
    const installStarted = Date.now();
    await preview.getByRole("button", { name: "Install", exact: true }).click();
    await page.locator('.toast-text', { hasText: "Installed Gull Pack" }).waitFor({ timeout: 20_000 });
    const installMs = Date.now() - installStarted;
    await installProcessGone(4);
    await page.locator('.plugin-row[data-kind="plugins"][data-name="gull-pack"]').waitFor({ timeout: 15_000 });
    await page.locator(".plugins-tabs").getByRole("tab", { name: "Skills" }).click();
    await search.fill("map");
    await homeSection.locator('.plugin-row[data-name="map"]').waitFor({ timeout: 15_000 });
    console.log(`Vera Plugin Install request times: preview ${previewMs}ms, install ${installMs}ms`);

    await search.fill("");
    await search.fill("vera-help");
    await page.locator(".plugin-row[data-kind=\"skills\"][data-name=\"vera-help\"]").waitFor({ timeout: 20_000 });

    // The sheet has the facts, both tabs, the menu and Try in a new chat.
    await page.locator(".plugin-row[data-name=\"vera-help\"] .plugin-row-main").click();
    const pluginSheet = page.locator("[data-overlay=\"plugin-detail\"]");
    await pluginSheet.waitFor({ timeout: 10_000 });
    await pluginSheet.locator("[data-plugin-tab=\"overview\"]").waitFor({ timeout: 5_000 });
    for (const fact of ["Location", "Scope", "Loads in", "Command", "Files"]) {
        if (await pluginSheet.locator(".plugin-facts dt").filter({ hasText: fact }).count() !== 1) throw new Error(`The facts do not include ${fact}.`);
    }
    await pluginSheet.locator("[data-plugin-tab=\"files\"]").click();
    await pluginSheet.locator(".plugin-file-path").waitFor({ timeout: 5_000 });
    await pluginSheet.locator("[data-plugin-file-view=\"source\"]").click();
    await pluginSheet.locator(".plugin-source").waitFor({ timeout: 5_000 });
    await pluginSheet.locator("[data-plugin-menu]").click();
    const menuItems = await page.locator("[role=\"menu\"] .menu-item").allInnerTexts();
    for (const item of ["Open in editor", process.platform === "darwin" ? "Show in Finder" : "Open folder", "Copy Markdown", "Copy path"]) {
        if (!menuItems.includes(item)) throw new Error(`The sheet menu does not offer ${item}: ${menuItems.join(", ")}`);
    }
    await page.keyboard.press("Escape");
    await page.locator("[role=\"menu\"]").waitFor({ state: "detached", timeout: 5_000 });

    // Try in a new chat opens a new chat with the command in the composer, not sent.
    await pluginSheet.locator("[data-plugin-try]").click();
    await page.waitForSelector("main[data-page=\"home\"]", { timeout: 10_000 });
    await until("the command in the new chat composer", async () => (await page.locator(".composer-input:visible").inputValue()) === "/vera-help");

    await openPage("customize");
    await page.locator("[data-plugins-add]").click();
    await page.getByRole("menuitem", { name: /Create a skill/ }).click();
    await page.waitForSelector('main[data-page="home"]', { timeout: 10_000 });
    // The unsent draft was only a command, so the new one replaces it.
    await until("the create skill command", async () => (await page.locator(".composer-input:visible").inputValue()) === "/create-skill");
    await page.waitForSelector('.context-chips:visible .chip-label:text-is("nest")');

    // Coverage lists what the window does, and the Tour opens the session by its status.
    await openPage("tour");
    await page.locator(".page-head .ghost-btn", { hasText: "Coverage" }).click();
    await page.waitForSelector(".coverage-row:visible", { timeout: 10_000 });
    await page.locator(".page-head .ghost-btn", { hasText: "Tour" }).click();
    const sessionCard = page.locator(".tour-card[data-card=\"completed\"]:not([disabled]), .tour-card[data-card=\"idle\"]:not([disabled])");
    await sessionCard.first().click({ timeout: 10_000 });
    await page.waitForSelector(`text=${REPLY}`, { timeout: 15_000 });

    // Settings leaves the right pane and its controls available.
    const modifier = process.platform === "darwin" ? "meta" : "control";
    const toggle = page.locator('[data-header-toggle="rightPane"]').first();
    if (await page.locator('[data-location="rightPane"]').count() === 0) await toggle.click();
    const pane = page.locator('[data-location="rightPane"]');
    await pane.waitFor({ timeout: 10_000 });
    const beforePane = await pane.evaluate((element) => ({ width: element.getBoundingClientRect().width, tabs: [...element.querySelectorAll('[data-tab]')].map((tab) => tab.getAttribute('data-tab')) }));

    // The command palette runs a command by name.
    await press(app, "K", [modifier]);
    const palette = page.locator("input[aria-label=\"Command palette\"]");
    await palette.waitFor({ timeout: 10_000 });
    await palette.fill("settings");
    await page.locator(".palette-row[data-command=\"go.settings\"]").waitFor({ timeout: 10_000 });
    await palette.press("Enter");
    await page.waitForSelector("main[data-page=\"settings\"]", { timeout: 10_000 });
    if (await page.locator("[data-overlay=\"palette\"]").count() !== 0) throw new Error("The palette stayed open after running a command.");
    if (!await pane.isVisible() || !await toggle.isVisible()) throw new Error("Settings hides the right pane or its button.");
    await press(app, "B", [modifier, "alt"]);
    await pane.waitFor({ state: "hidden", timeout: 10_000 });
    await press(app, "B", [modifier, "alt"]);
    await pane.waitFor({ timeout: 10_000 });
    // Plugins fills the area, so the pane is away until Settings is shown again.
    await openPage("customize");
    await pane.waitFor({ state: "hidden", timeout: 10_000 });
    if (await toggle.isVisible()) throw new Error("Plugins shows the right pane's button.");
    await openPage("settings");
    await pane.waitFor({ timeout: 10_000 });
    const afterPane = await pane.evaluate((element) => ({ width: element.getBoundingClientRect().width, tabs: [...element.querySelectorAll('[data-tab]')].map((tab) => tab.getAttribute('data-tab')) }));
    if (JSON.stringify(afterPane) !== JSON.stringify(beforePane)) throw new Error(`Right pane changed: ${JSON.stringify({ beforePane, afterPane })}`);
    await openPage("settings");

    // Settings > Data counts this home's sessions.
    await page.locator(".rail-row", { hasText: "Data" }).click();
    await page.locator(".setting", { hasText: "Desktop folder" }).waitFor({ timeout: 10_000 });
    await until("the session count", async () => /\b1\b/.test(await page.locator(".setting", { hasText: "Sessions" }).first().innerText()));

    // Settings > Keyboard and the shortcuts sheet list the palette's keys.
    await page.locator(".rail-row", { hasText: "Keyboard" }).click();
    await page.locator(".settings-col").getByText("Command Palette", { exact: true }).first().waitFor({ timeout: 10_000 });
    await press(app, "/", [modifier]);
    const sheet = page.locator("[data-overlay=\"shortcuts\"]");
    await sheet.getByText("Command Palette", { exact: true }).first().waitFor({ timeout: 10_000 });
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "detached", timeout: 10_000 });

    // Full access stays out of the approval menus until Settings > Approvals turns it on, and turning it on asks first.
    const approvalModes = async () => {
        await press(app, "N", [modifier]);
        await openPermissionMenu(page.locator(".home-composer:visible"));
        await page.locator(".approval-menu").waitFor({ timeout: 5_000 });
        const names = await page.locator(".approval-menu .approval-item-name").allInnerTexts();
        await page.keyboard.press("Escape");
        await page.locator(".approval-menu").waitFor({ state: "detached", timeout: 5_000 });
        await page.keyboard.press("Escape");
        return names;
    };
    if ((await approvalModes()).includes("Full access")) throw new Error("New Chat offers Full access before it was turned on.");
    await press(app, ",", [modifier]);
    await page.locator(".rail-row", { hasText: "Approvals" }).click();
    const offer = page.getByRole("switch", { name: "Offer Full access" });
    await offer.waitFor({ timeout: 10_000 });
    if (await offer.getAttribute("aria-checked") !== "false") throw new Error("Offer Full access starts on.");
    await offer.click();
    const ask = page.locator(".setting-confirm");
    await ask.getByRole("button", { name: "Cancel" }).click();
    await ask.waitFor({ state: "detached", timeout: 5_000 });
    if (await offer.getAttribute("aria-checked") !== "false") throw new Error("Cancel turned Full access on.");
    await offer.click();
    await ask.getByRole("button", { name: "Offer Full access" }).click();
    await until("Full access on", async () => await offer.getAttribute("aria-checked") === "true");
    if (!(await approvalModes()).includes("Full access")) throw new Error("New Chat does not offer Full access after it was turned on.");

    // Go to Session opens the session by name.
    await press(app, "P", [modifier]);
    const finder = page.locator("input[aria-label=\"Go to session\"]");
    await finder.waitFor({ timeout: 10_000 });
    await page.locator(".palette-row[data-session]").first().click();
    await page.waitForSelector(`text=${REPLY}`, { timeout: 15_000 });
    console.log("pages e2e passed");
} catch (error) {
    failed = true;
    console.error(error);
    if (page !== undefined) console.error("Page text:", await page.locator(".app").first().innerText().catch(() => "unreadable"));
} finally {
    await trial.cleanup();
    provider.closeAllConnections();
    await new Promise((resolve) => provider.close(resolve));
}
process.exit(failed ? 1 : 0);
