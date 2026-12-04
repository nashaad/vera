import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { basename, dirname, join } from "node:path";
import { configureFauxHome, streamChunk, until } from "./faux-home.mjs";
import { MODIFIER, press, startTrial } from "./trial.mjs";

const seen = [];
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
        seen.push(JSON.stringify(body.messages));
        if (body.stream === false) {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify({ id: "reply", model: body.model, choices: [{ index: 0, message: { role: "assistant", content: "Done." }, finish_reason: "stop" }] }));
            return;
        }
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(streamChunk(body.model, { content: "Done." }));
        response.write(streamChunk(body.model, {}, "stop"));
        response.end("data: [DONE]\n\n");
    });
});

function copies(root) {
    const found = [];
    function walk(dir) {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const path = join(dir, entry.name);
            if (entry.isDirectory()) walk(path);
            else if (entry.name === "report.txt") found.push(path);
        }
    }
    walk(root);
    return found;
}

const selectedLineText = (line) => line.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    const text = selection.toString();
    selection.removeAllRanges();
    return text;
});
const fillGeometry = (page) => page.evaluate(() => {
    const app = document.querySelector(".app");
    const pane = document.querySelector('.location[data-location="rightPane"]');
    const top = pane.querySelector(":scope > .pane-top");
    const tab = top.querySelector('.switcher-item[role="tab"]');
    const fileTabs = pane.querySelector(".file-tabs");
    const bar = pane.querySelector(".file-preview-bar");
    const line = pane.querySelector(".files-code diffs-container").shadowRoot.querySelector('[data-line="1"]');
    const probe = document.createElement("div");
    probe.style.cssText = "position:absolute;visibility:hidden;width:var(--traffic-room)";
    app.append(probe);
    const trafficRoom = probe.getBoundingClientRect().width;
    probe.remove();
    return {
        platform: app.dataset.platform,
        trafficRoom,
        tabLeft: tab.getBoundingClientRect().left,
        paneTopHeight: top.getBoundingClientRect().height,
        fileTabsHeight: fileTabs.getBoundingClientRect().height,
        barHeight: bar.getBoundingClientRect().height,
        lineHeight: line.getBoundingClientRect().height,
    };
});

const layoutGeometry = (page) => page.evaluate(() => {
    const rect = (element) => {
        if (element === null || element.getClientRects().length === 0) return null;
        const box = element.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height };
    };
    return {
        viewport: { width: window.innerWidth, height: window.innerHeight },
        pane: rect(document.querySelector('.location[data-location="rightPane"]')),
        sidebar: rect(document.querySelector('.location[data-location="sidebar"]')),
        stage: rect(document.querySelector('.workbench > .stage')),
        sashes: [...document.querySelectorAll('[data-sash="sidebar"], [data-sash="rightPane"]')].map(rect),
        filled: document.documentElement.hasAttribute("data-window-fill"),
    };
});

function assertFilled(layout, label) {
    const { viewport, pane, sidebar, stage, sashes, filled } = layout;
    if (!filled || pane === null || Math.abs(pane.x) > 0.5 || Math.abs(pane.y) > 0.5
        || Math.abs(pane.width - viewport.width) > 0.5 || Math.abs(pane.height - viewport.height) > 0.5
        || sidebar !== null || stage !== null || sashes.some((sash) => sash !== null)) {
        throw new Error(`${label} did not fill the window: ${JSON.stringify(layout)}`);
    }
}

function assertPageRestored(layout, label) {
    if (layout.filled || layout.sidebar === null || layout.stage === null) {
        throw new Error(`${label} did not restore the page: ${JSON.stringify(layout)}`);
    }
}

function assertRestored(layout, before, label) {
    if (layout.filled || layout.sidebar === null || layout.stage === null || layout.pane === null
        || layout.sashes.length !== 2 || layout.sashes.some((sash) => sash === null)
        || Math.abs(layout.sidebar.width - before.sidebar.width) > 0.5
        || Math.abs(layout.stage.width - before.stage.width) > 0.5
        || Math.abs(layout.pane.width - before.pane.width) > 0.5) {
        throw new Error(`${label} did not restore the layout: ${JSON.stringify({ before, layout })}`);
    }
}

async function settingsGeometry(page) {
    await page.locator('main[data-page="settings"]').waitFor();
    await page.getByRole("switch", { name: "Reduce motion" }).waitFor();
    const layout = await layoutGeometry(page);
    const samePane = await page.evaluate(() => window.savedFillPane === document.querySelector('.location[data-location="rightPane"]'));
    if (layout.sidebar === null || layout.stage === null || layout.pane !== null || !samePane) {
        throw new Error(`Settings did not retain the hidden pane and normal layout: ${JSON.stringify({ layout, samePane })}`);
    }
    return layout;
}

function assertSameSettings(before, after) {
    for (const area of ["sidebar", "stage"]) {
        for (const property of ["x", "y", "width", "height"]) {
            if (Math.abs(before[area][property] - after[area][property]) > 0.5) {
                throw new Error(`Settings ${area}.${property} changed: ${JSON.stringify({ before, after })}`);
            }
        }
    }
}

const trial = startTrial();
let failed = false;
let page;
try {
    await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
    configureFauxHome(trial.home, provider.address().port);
    const repository = join(trial.trialRoot, "crow-repo");
    mkdirSync(repository);
    execFileSync("git", ["init", "--quiet", repository]);
    const source = join(trial.trialRoot, "report.txt");
    writeFileSync(source, "a crow report");
    const many = Array.from({ length: 9 }, (_, index) => join(trial.trialRoot, `file-${index}.txt`));
    for (const file of many) writeFileSync(file, "crow");
    mkdirSync(trial.home, { recursive: true });
    const app = await trial.launch();
    await app.evaluate(({ BrowserWindow, dialog }, file) => {
        BrowserWindow.getAllWindows()[0].setContentSize(1400, 900);
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    }, source);
    page = await app.firstWindow();
    await page.waitForSelector('.app[data-sessions="0"]', { timeout: 45_000 });
    await trial.waitForHost();
    await app.evaluate(({ dialog }, files) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: files });
    }, many);
    await page.getByRole("button", { name: "Attach files" }).click();
    await page.waitForSelector('text=A message can have up to 8 attachments.');
    if (await page.locator(".chip-file").count() !== 8) throw new Error("The file limit did not keep eight chips.");
    while (await page.locator(".chip-file").count() > 0) await page.locator(".chip-file .chip-x").first().click();
    await app.evaluate(({ dialog }, file) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    }, source);
    await page.locator(".composer-input").evaluate((input, path) => {
        const data = new DataTransfer();
        data.setData("text/plain", path);
        input.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
    }, source);
    await page.waitForSelector('.chip-file:has-text("report.txt")');
    await page.getByRole("button", { name: "Remove report.txt" }).click();
    await page.getByRole("button", { name: "Attach files" }).click();
    await page.waitForSelector('.chip-file:has-text("report.txt")');
    if (copies(trial.home).length !== 0) throw new Error("The file was copied before send.");
    await page.getByRole("button", { name: "Remove report.txt" }).click();
    if (copies(trial.home).length !== 0) throw new Error("Removing a chip copied the file.");
    await page.getByRole("button", { name: "Attach files" }).click();
    await page.waitForSelector('.chip-file:has-text("report.txt")');
    const input = page.locator(".composer-input");
    await input.fill("Read this report");
    await input.press("Enter");
    await until("the file reference", () => seen.some((body) => body.includes("Attached files:") && body.includes("report.txt")));
    const firstSession = await page.locator(".transcript-scroll[data-session]").getAttribute("data-session");
    if (firstSession === null) throw new Error("The first session has no id.");
    await until("the copied file", () => copies(trial.home).length === 1);
    const [copied] = copies(trial.home);
    if (!copied.includes(".jsonl.files/") || readFileSync(copied, "utf8") !== "a crow report") throw new Error(`Unexpected copy: ${copied}`);
    writeFileSync(join(dirname(copied), "empty.txt"), "");
    await page.getByRole('button', { name: 'Toggle Right Pane' }).click();
    await page.locator('[data-pane-launcher]').click();
    await page.locator('[data-pane-option="core.files"]').click();
    await page.locator('.vera-file-tree').getByRole('treeitem', { name: /report\.txt/ }).click();
    await page.locator('.files-code [data-line]', { hasText: 'a crow report' }).waitFor();
    const sourceSelection = await selectedLineText(page.locator('.files-code [data-line="1"]'));
    if (sourceSelection !== "a crow report") throw new Error(`Unexpected source selection: ${JSON.stringify(sourceSelection)}`);
    const beforeFill = await fillGeometry(page);
    const normalLayout = await layoutGeometry(page);
    await page.evaluate(() => { window.savedFillPane = document.querySelector('.location[data-location="rightPane"]'); });
    await press(app, ",", [MODIFIER]);
    const normalSettings = await settingsGeometry(page);
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await page.locator('.vera-file-tree').getByRole('treeitem', { name: /report\.txt/ }).click();
    await page.locator('.files-code [data-line]', { hasText: 'a crow report' }).waitFor();

    await page.getByRole("button", { name: "Fill window", exact: true }).click();
    await page.getByRole("button", { name: "Restore window", exact: true }).waitFor();
    const filledLayout = await layoutGeometry(page);
    console.log("Files fill layout", JSON.stringify(filledLayout));
    assertFilled(filledLayout, "Files");
    const afterFill = await fillGeometry(page);
    if (afterFill.platform === "darwin" && (!Number.isFinite(afterFill.trafficRoom) || afterFill.trafficRoom <= 0 || afterFill.tabLeft < afterFill.trafficRoom)) {
        throw new Error(`The first pane tab overlaps traffic-light room: ${JSON.stringify(afterFill)}`);
    }
    for (const property of ["paneTopHeight", "fileTabsHeight", "barHeight", "lineHeight"]) {
        if (Math.abs(beforeFill[property] - afterFill[property]) > 0.2) {
            throw new Error(`Fill window changed ${property}: ${JSON.stringify({ beforeFill, afterFill })}`);
        }
    }
    console.log("Fill window geometry", JSON.stringify({ beforeFill, afterFill }));

    await page.getByRole("button", { name: "Files options" }).click();
    await page.getByRole("menuitemcheckbox", { name: "Word wrap" }).click();
    await page.getByRole("button", { name: "New tab", exact: true }).click();
    const paneSearch = page.getByRole("textbox", { name: "Search panes" });
    await paneSearch.fill("Browser");
    await page.locator('[data-pane-option="core.browser"]').waitFor();
    await page.getByRole("button", { name: "New tab", exact: true }).click();
    assertFilled(await layoutGeometry(page), "Files after menus");

    await press(app, ",", [MODIFIER]);
    const filledSettings = await settingsGeometry(page);
    if (!filledSettings.filled) throw new Error("Settings cleared the fill flag.");
    assertSameSettings(normalSettings, filledSettings);
    console.log("Settings layout while filled", JSON.stringify(filledSettings));
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await page.getByRole("button", { name: "Restore window", exact: true }).waitFor();
    assertFilled(await layoutGeometry(page), "Files after Settings");
    if (!await page.evaluate(() => window.savedFillPane === document.querySelector('.location[data-location="rightPane"]'))) {
        throw new Error("The right pane was remounted after Settings.");
    }

    await page.getByRole("button", { name: "Restore window", exact: true }).click();
    assertRestored(await layoutGeometry(page), normalLayout, "Restore button");
    await page.getByRole("button", { name: "Fill window", exact: true }).click();
    assertFilled(await layoutGeometry(page), "Files before Escape");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Fill window", exact: true }).waitFor();
    assertRestored(await layoutGeometry(page), normalLayout, "Escape");

    await page.getByRole("button", { name: "Fill window", exact: true }).click();
    await press(app, "N", [MODIFIER]);
    await page.locator('main[data-page="home"]').waitFor({ state: "attached" });
    const homeLayout = await layoutGeometry(page);
    console.log("New Chat after fill", JSON.stringify(homeLayout));
    assertPageRestored(homeLayout, "New Chat");
    await page.locator('main[data-page="home"]').waitFor();
    await press(app, "[", [MODIFIER]);
    await page.getByRole("button", { name: "Fill window", exact: true }).waitFor();
    assertRestored(await layoutGeometry(page), normalLayout, "Session after New Chat");

    await page.getByRole("button", { name: "Fill window", exact: true }).click();
    await press(app, "K", [MODIFIER]);
    await page.getByRole("textbox", { name: "Command palette" }).fill("Plugins");
    await page.locator('[data-command="go.customize"]').click();
    await page.locator('main[data-page="customize"]').waitFor({ state: "attached" });
    const pluginsLayout = await layoutGeometry(page);
    console.log("Plugins after fill", JSON.stringify(pluginsLayout));
    assertPageRestored(pluginsLayout, "Plugins");
    await page.locator('main[data-page="customize"]').waitFor();
    await press(app, "[", [MODIFIER]);
    await page.getByRole("button", { name: "Fill window", exact: true }).waitFor();
    assertRestored(await layoutGeometry(page), normalLayout, "Session after Plugins");

    await page.getByRole("button", { name: "Fill window", exact: true }).click();
    await press(app, ",", [MODIFIER]);
    if (!(await settingsGeometry(page)).filled) throw new Error("Settings cleared the fill flag.");
    await press(app, "N", [MODIFIER]);
    await page.locator('main[data-page="home"]').waitFor({ state: "attached" });
    assertPageRestored(await layoutGeometry(page), "New Chat from Settings");
    await page.locator('main[data-page="home"]').waitFor();
    await press(app, "[", [MODIFIER]);
    if ((await settingsGeometry(page)).filled) throw new Error("Returning to Settings restored the fill flag.");
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await page.getByRole("button", { name: "Fill window", exact: true }).waitFor();
    assertRestored(await layoutGeometry(page), normalLayout, "Session after Settings and New Chat");
    console.log("Settings to New Chat restored the layout");

    await page.locator('.vera-file-tree').getByRole('treeitem', { name: /report\.txt/ }).click();
    await page.locator('.files-code [data-line]', { hasText: 'a crow report' }).waitFor();
    await page.evaluate(() => {
        const picker = document.createElement("input");
        picker.type = "file";
        picker.id = "test-file";
        document.body.append(picker);
    });
    await page.locator("#test-file").setInputFiles(source);
    await page.locator(".transcript-scroll[data-session]").evaluate((target) => {
        const transfer = new DataTransfer();
        transfer.items.add(document.querySelector("#test-file").files[0]);
        target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }));
    });
    await page.waitForSelector('.chip-file:has-text("report.txt")');
    await input.fill("Another report");
    await input.press("Enter");
    await until("the renamed reference", () => seen.some((body) => body.includes("report 2.txt")));
    if (readFileSync(copied.replace("report.txt", "report 2.txt"), "utf8") !== "a crow report") throw new Error("The second copy is missing.");
    await page.locator('.vera-file-tree').getByRole('treeitem', { name: /empty\.txt/ }).click();
    await page.getByText("Empty file", { exact: true }).waitFor();
    if (await page.locator('.file-preview .files-code, .file-preview diffs-container').count() !== 0) {
        throw new Error("The empty file displayed a code view.");
    }
    await page.locator('.vera-file-tree').getByRole('treeitem', { name: /report\.txt/ }).click();
    await page.locator('.files-code [data-line]', { hasText: 'a crow report' }).waitFor();

    await page.getByRole("button", { name: "New Chat", exact: true }).click();
    await app.evaluate(({ dialog }, folder) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
    }, repository);
    await page.getByRole("button", { name: /No folder/ }).click();
    await page.getByRole("menuitem", { name: /Open folder/ }).click();
    await page.locator(".context-chips .chip-label", { hasText: basename(repository) }).waitFor();
    const folderInput = page.locator(".home-composer .composer-input");
    await folderInput.fill("Check the crow ledger");
    await folderInput.press("Enter");
    await page.locator('main[data-page="session"]').waitFor();
    const secondSession = await page.locator(".transcript-scroll[data-session]").getAttribute("data-session");
    if (secondSession === null || secondSession === firstSession) throw new Error("The second session has no distinct id.");
    await page.locator('[data-pane-launcher]').click();
    await page.locator('[data-pane-option="core.changes"]').click();
    const changes = page.locator(".changes-view");
    await changes.waitFor();
    await changes.getByText("This repository has no commits yet.", { exact: true }).waitFor();
    const beforeChanges = await layoutGeometry(page);
    await changes.getByRole("button", { name: "Fill window", exact: true }).click();
    assertFilled(await layoutGeometry(page), "Changes");
    await changes.getByRole("button", { name: "More changes actions" }).click();
    await page.getByRole("menuitemcheckbox", { name: "Wrap long lines" }).click();
    assertFilled(await layoutGeometry(page), "Changes after menu");
    await page.keyboard.press("Escape");
    await changes.getByRole("button", { name: "Fill window", exact: true }).waitFor();
    assertRestored(await layoutGeometry(page), beforeChanges, "Changes Escape");
    console.log("Changes fill, menu and Escape passed");

    await page.getByRole("tab", { name: "Files", exact: true }).click();
    await page.getByRole("button", { name: "Fill window", exact: true }).click();
    await press(app, "P", [MODIFIER]);
    await page.locator(`[data-overlay="sessions"] [data-session="${firstSession}"]`).click();
    await until("the first session", async () => await page.locator(".transcript-scroll[data-session]").getAttribute("data-session") === firstSession);
    await page.getByRole("button", { name: "Restore window", exact: true }).waitFor();
    assertFilled(await layoutGeometry(page), "First session after switching");
    await press(app, "P", [MODIFIER]);
    await page.locator(`[data-overlay="sessions"] [data-session="${secondSession}"]`).click();
    await until("the second session", async () => await page.locator(".transcript-scroll[data-session]").getAttribute("data-session") === secondSession);
    await page.getByRole("button", { name: "Restore window", exact: true }).waitFor();
    assertFilled(await layoutGeometry(page), "Second session after switching");
    await page.getByRole("button", { name: "Restore window", exact: true }).click();
    console.log("Fill survived switching between sessions");

    await page.getByRole("tab", { name: "Files", exact: true }).click();
    await press(app, "W", [MODIFIER]);
    await page.getByRole("tab", { name: "Files", exact: true }).waitFor({ state: "detached" });
    await page.getByRole("tab", { name: "Changes", exact: true }).click();
    await page.getByRole("button", { name: "Fill window", exact: true }).click();
    await press(app, "P", [MODIFIER]);
    await page.locator(`[data-overlay="sessions"] [data-session="${firstSession}"]`).click();
    await until("the chat session", async () => await page.locator(".transcript-scroll[data-session]").getAttribute("data-session") === firstSession);
    await page.getByText("This chat has no folder to compare.", { exact: true }).waitFor();
    assertFilled(await layoutGeometry(page), "Changes after switching to a chat");
    await page.locator('.location[data-location="rightPane"] [role="tab"][aria-selected="true"]').focus();
    await page.keyboard.press("Escape");
    await until("Escape to restore after switching to a chat", async () => !(await layoutGeometry(page)).filled);
    assertPageRestored(await layoutGeometry(page), "Chat after Escape");
    console.log("Escape restored Changes after switching to a chat");
    console.log("files e2e passed");
} catch (error) {
    failed = true;
    console.error(error);
    if (page !== undefined) console.error("Page text:", await page.locator(".app").innerText().catch(() => "unreadable"));
} finally {
    await trial.cleanup();
    provider.closeAllConnections();
    await new Promise((resolve) => provider.close(resolve));
}
process.exit(failed ? 1 : 0);
