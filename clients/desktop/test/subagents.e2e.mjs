// Subagents test for the desktop window. Run with: node clients/desktop/test/subagents.e2e.mjs
// The provider's first reply to the main session starts an async subagent; the child and the follow-ups answer in text.
// The call shows as a card, the card and the Session menu open the Subagents tab, and the tab lists the child under Done.
// A message typed in the child's detail reaches the child, and its answer shows there without reaching the main session.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

import { configureFauxHome, streamChunk, until } from "./faux-home.mjs";
import { MODIFIER, press, startTrial } from "./trial.mjs";

const DESCRIPTION = "Count the doubloons in the hold";
const CHILD_REPLY = "Forty doubloons lie in the hold.";
const MAIN_REPLY = "The crow is waiting on the count.";
const MESSAGE = "Recount the starboard chest";
const MESSAGE_REPLY = "Twelve more doubloons sit in the starboard chest.";

const requests = [];
let spawned = 0;
let heldChild;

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
        const messages = body.messages ?? [];
        const text = JSON.stringify(messages);
        const child = !text.includes("Hello crow");
        const last = messages.at(-1);
        requests.push({ child, text });
        const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
        if (body.stream === false) {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify({ id: "reply", model: body.model, choices: [{ index: 0, message: { role: "assistant", content: "Crow" }, finish_reason: "stop" }], usage }));
            return;
        }
        response.writeHead(200, { "content-type": "text/event-stream" });
        if (!child && last?.role === "user" && spawned === 0) {
            spawned += 1;
            const call = { index: 0, id: "call-1", type: "function", function: { name: "async_subagent", arguments: JSON.stringify({ description: DESCRIPTION }) } };
            response.write(streamChunk(body.model, { role: "assistant", tool_calls: [call] }, "tool_calls"));
        } else {
            const asked = child && JSON.stringify(last ?? {}).includes(MESSAGE);
            if (child && !asked && heldChild === undefined) {
                response.write(streamChunk(body.model, { role: "assistant" }));
                heldChild = { response, model: body.model };
                return;
            }
            response.write(streamChunk(body.model, { role: "assistant", content: asked ? MESSAGE_REPLY : child ? CHILD_REPLY : MAIN_REPLY }, "stop"));
        }
        response.end("data: [DONE]\n\n");
    });
});

const trial = startTrial();
let failed = false;
let page;

const pane = '[data-location="rightPane"]';
const tabs = () => page.locator(`${pane} [data-switcher="rightPane"] [data-tab][data-container="core.subagents"]`);
const card = () => page.locator(".subagent-card");

async function sessionMenu(label) {
    await page.locator("[data-session-menu]").click();
    await page.locator(".menu-item", { hasText: label }).first().click();
}

try {
    await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
    configureFauxHome(trial.home, provider.address().port, "auto");
    // Without a subagent model the launch waits for setup. The child runs on the home's own model.
    const configPath = join(trial.home, "config.json");
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    config.model_assignments.subagents = { ...config.model_assignments.compaction, allow_self: true };
    writeFileSync(configPath, JSON.stringify(config, null, 2));
    const folder = join(trial.home, "..", "work");
    mkdirSync(folder, { recursive: true });

    const app = await trial.launch();
    await app.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, folder);
    page = await app.firstWindow();
    await page.waitForSelector(".app[data-sessions]", { timeout: 45_000 });
    await trial.waitForHost();

    const input = page.locator(".home-composer .composer-input");
    await input.fill("Hello crow");
    await page.getByRole("button", { name: /No folder/ }).click();
    await page.getByRole("menuitem", { name: /Open folder/ }).click();
    await page.waitForSelector(`.context-chips .chip-label:text-is("${folder.split("/").pop()}")`);
    await input.press("Enter");
    await page.waitForSelector("[data-session][data-phase=\"attached\"]", { timeout: 45_000 });

    // The call is a card of its own, titled by its description, and the run line does not carry it.
    await card().waitFor({ timeout: 45_000 });
    if ((await card().count()) !== 1) throw new Error(`The transcript shows ${await card().count()} subagent cards.`);
    if (!(await card().innerText()).includes(DESCRIPTION)) throw new Error(`The card reads "${await card().innerText()}".`);
    await page.waitForSelector(`text=${MAIN_REPLY}`, { timeout: 45_000 }).catch(() => undefined);
    if ((await page.locator(".run-head").filter({ hasText: /subagent/i }).count()) !== 0) throw new Error("A run line still names the subagent call.");
    if ((await tabs().count()) !== 0) throw new Error("The Subagents tab was open before anything asked for it.");

    // Hold the child's stream until the list shows its running state.
    await until("the child stream held", async () => heldChild !== undefined);
    await sessionMenu("Subagents");
    const list = page.locator(`${pane} .subagents`);
    await list.waitFor({ timeout: 15_000 });
    const active = list.locator('section[aria-label="Active subagents"]');
    await until("the listed working child", async () => {
        const row = active.locator('.subagents-row[data-open="true"]');
        return (await row.count()) === 1 && (await row.innerText()).includes("Working");
    }, 45_000);
    if ((await active.locator(".tasks-heading").innerText()) !== "Active · 1") throw new Error("The Active heading does not count the running child.");
    if ((await list.locator('section[aria-label="Finished subagents"]').count()) !== 0) throw new Error("Done is shown before a child finishes.");
    await active.locator(".subagents-row").click();
    const runningDetail = page.locator(`${pane} .subagent-detail`);
    await runningDetail.getByRole("button", { name: "Stop", exact: true }).waitFor();
    const checkViewActions = async () => {
        const head = runningDetail.locator(".subagent-head");
        const view = page.locator(`${pane} .view[data-view="core.subagents"][data-merged="true"]:visible`);
        if (await view.count() !== 1) throw new Error("The Subagents view is not merged.");
        await head.hover({ position: { x: 10, y: 10 } });
        const actions = view.locator(".view-actions");
        await until("the view actions visible", async () => Number(await actions.evaluate((node) => getComputedStyle(node).opacity)) > 0.99);
        const menu = await actions.boundingBox();
        if (menu === null) throw new Error("The view actions have no box.");
        for (const label of ["Open chat", "Stop"]) {
            const box = await runningDetail.getByRole("button", { name: label, exact: true }).boundingBox();
            if (box === null) throw new Error(`${label} has no box.`);
            if (box.x < menu.x + menu.width && box.x + box.width > menu.x && box.y < menu.y + menu.height && box.y + box.height > menu.y) {
                throw new Error(`The view actions overlap ${label}: ${JSON.stringify({ menu, box })}.`);
            }
        }
    };
    await checkViewActions();
    const narrowSash = page.getByRole("separator", { name: "Resize rightPane" });
    if (Number(await narrowSash.getAttribute("aria-valuenow")) !== 440) throw new Error("The right pane did not start at 440 px.");
    const defaultHeader = await runningDetail.locator(".subagent-head").evaluate((head) => {
        const state = head.querySelector(".subagent-state");
        const actions = [...head.querySelectorAll(".subagent-action")];
        const style = getComputedStyle(state);
        const colorProbe = document.createElement("span");
        colorProbe.style.color = "var(--vera-accent)";
        state.append(colorProbe);
        const accent = getComputedStyle(colorProbe).color;
        colorProbe.style.color = "var(--vera-text-muted)";
        const muted = getComputedStyle(colorProbe).color;
        colorProbe.remove();
        return {
            word: state.textContent,
            color: style.color,
            accent,
            muted,
            border: style.borderTopWidth,
            padding: style.padding,
            gap: getComputedStyle(head).gap,
            stateWidth: state.clientWidth,
            stateScrollWidth: state.scrollWidth,
            right: actions.at(-1).getBoundingClientRect().right,
            headRight: head.getBoundingClientRect().right,
        };
    });
    if (defaultHeader.word !== "Working" || defaultHeader.color !== defaultHeader.muted || defaultHeader.color === defaultHeader.accent || defaultHeader.border !== "0px" || defaultHeader.padding !== "0px" || defaultHeader.gap !== "7px" || defaultHeader.stateScrollWidth > defaultHeader.stateWidth || defaultHeader.right > defaultHeader.headRight + 0.5) {
        throw new Error(`Default running header changed: ${JSON.stringify(defaultHeader)}.`);
    }
    const narrowWidth = Number(await narrowSash.getAttribute("aria-valuemin"));
    for (let attempt = 0; attempt < 100 && Number(await narrowSash.getAttribute("aria-valuenow")) > narrowWidth; attempt += 1) {
        await narrowSash.press("ArrowRight");
    }
    if (Number(await narrowSash.getAttribute("aria-valuenow")) !== narrowWidth) throw new Error("Could not narrow the right pane.");
    await checkViewActions();
    const runningHeader = await runningDetail.getByRole("button", { name: "Open chat", exact: true }).evaluate((button) => {
        const text = document.createRange();
        text.selectNodeContents(button);
        const head = button.parentElement;
        const title = head.querySelector(".subagent-title");
        const stop = [...head.querySelectorAll("button")].find((item) => item.textContent.trim() === "Stop");
        const state = head.querySelector(".subagent-state");
        const stopText = document.createRange();
        stopText.selectNodeContents(stop);
        return {
            lines: text.getClientRects().length,
            buttonWidth: button.clientWidth,
            buttonScrollWidth: button.scrollWidth,
            stopLines: stopText.getClientRects().length,
            stopWidth: stop.clientWidth,
            stopScrollWidth: stop.scrollWidth,
            stopRight: stop.getBoundingClientRect().right,
            headRight: head.getBoundingClientRect().right,
            titleWidth: title.clientWidth,
            titleScrollWidth: title.scrollWidth,
            stateWidth: state.clientWidth,
            stateScrollWidth: state.scrollWidth,
            stateOverflow: getComputedStyle(state).textOverflow,
        };
    });
    if (runningHeader.lines !== 1 || runningHeader.buttonScrollWidth > runningHeader.buttonWidth || runningHeader.stopLines !== 1 || runningHeader.stopScrollWidth > runningHeader.stopWidth || runningHeader.stopRight > runningHeader.headRight + 0.5 || runningHeader.titleScrollWidth <= runningHeader.titleWidth || (runningHeader.stateScrollWidth > runningHeader.stateWidth && (runningHeader.titleWidth > 0.5 || runningHeader.stateOverflow !== "ellipsis"))) {
        throw new Error(`Running subagent header does not fit: ${JSON.stringify(runningHeader)}.`);
    }
    await runningDetail.getByRole("button", { name: "Back to subagents" }).click();
    await list.waitFor();
    const family = page.locator('.session-item[data-depth="0"]:has(.session-fold)').first();
    const fold = family.locator('.session-fold');
    await until("collapsed working family", async () => (await fold.count()) === 1 && (await fold.getAttribute('aria-expanded')) === 'false' && (await fold.locator('.session-count').innerText()) === '1', 45_000);
    if (await page.locator('.session-row[data-nested="true"]').count()) throw new Error('A collapsed child is visible.');
    await fold.click();
    const childRow = page.locator('.session-row[data-nested="true"]');
    await childRow.waitFor();
    const holdMs = Math.min(120_000, Math.max(0, Number(process.env.NESTED_FIXTURE_HOLD_MS) || 0));
    if (holdMs > 0) {
        if (process.env.NESTED_FIXTURE_REDUCE_MOTION === '1') {
            await page.evaluate(() => document.documentElement.setAttribute('data-reduce-motion', 'true'));
        }
        console.log(`Sidebar fixture: home=${trial.home} electron=${app.process().pid} hold=${holdMs}ms reduced=${process.env.NESTED_FIXTURE_REDUCE_MOTION === '1'}`);
        await new Promise((resolve) => setTimeout(resolve, holdMs));
    }
    if (await fold.getAttribute('aria-expanded') !== 'true') throw new Error('The child count did not expand the family.');
    const spinner = page.locator('.session-item[data-nested="true"] .session-spinner');
    await page.mouse.move(0, 0);
    await spinner.waitFor();
    if (!(await childRow.getAttribute('aria-label')).includes('Working')) throw new Error('The child row does not announce its working status.');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    if (await spinner.evaluate((node) => getComputedStyle(node).animationName) !== 'none') throw new Error('System reduced motion did not stop the indicator.');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.evaluate(() => document.documentElement.setAttribute('data-reduce-motion', 'true'));
    if (await spinner.evaluate((node) => getComputedStyle(node).animationName) !== 'none') throw new Error('Reduce motion did not stop the indicator.');
    await page.evaluate(() => document.documentElement.setAttribute('data-reduce-motion', 'false'));
    const motion = () => spinner.evaluate((node) => getComputedStyle(node).animationName);
    await until('visible indicator animates', async () => await motion() === 'session-spin');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide());
    await until('hidden window stops indicator', async () => await motion() === 'none');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].showInactive());
    await until('shown window resumes indicator', async () => await motion() === 'session-spin');
    await press(app, 'B', [MODIFIER]);
    await until('hidden sidebar stops indicator', async () => await spinner.count() === 0 || await motion() === 'none');
    await press(app, 'B', [MODIFIER]);
    await fold.waitFor();
    await fold.click();
    await page.mouse.move(0, 0);
    await until('shown sidebar resumes indicator', async () => await spinner.count() === 1 && await motion() === 'session-spin');
    const geometry = await family.locator('.session-name').evaluate((name) => {
        const caret = name.closest('.session-line').querySelector('.session-fold');
        return { gap: caret.getBoundingClientRect().left - name.getBoundingClientRect().right };
    });
    if (geometry.gap < 0) throw new Error(`The caret overlaps the title: ${geometry.gap}`);
    const childId = await childRow.getAttribute('data-session');
    await childRow.click();
    await page.waitForSelector(`.transcript-scroll[data-session="${childId}"]`);
    const sash = page.getByRole('separator', { name: 'Resize sidebar' });
    await sash.focus();
    for (let index = 0; index < 12; index += 1) await sash.press('ArrowRight');
    const parentSpacer = family.locator('.session-line-spacer');
    const spacerBox = await parentSpacer.boundingBox();
    if (spacerBox === null || spacerBox.width < 4) throw new Error('The parent has no blank row area to test.');
    const parentLineBox = await family.locator('.session-line').boundingBox();
    if (parentLineBox === null) throw new Error('The parent row is not visible.');
    await page.mouse.click(spacerBox.x + spacerBox.width / 2, parentLineBox.y + parentLineBox.height / 2);
    await card().waitFor();
    await fold.focus();
    await fold.press('Enter');
    if (await childRow.count()) throw new Error('Keyboard collapse left the child visible.');
    await fold.press('Enter');
    await childRow.waitFor();
    heldChild.response.write(streamChunk(heldChild.model, { content: CHILD_REPLY }, "stop"));
    heldChild.response.end("data: [DONE]\n\n");
    await until("the child moves to Done", async () => {
        const done = list.locator('section[aria-label="Finished subagents"]');
        return (await done.count()) === 1 && (await done.innerText()).includes(DESCRIPTION)
            && (await active.locator(".tasks-heading").innerText()) === "Active · 0";
    }, 45_000);
    await until("the child stops working", async () => !(await childRow.getAttribute('aria-label')).includes('Working'), 45_000);
    const doneText = await list.locator('section[aria-label="Finished subagents"]').innerText();
    if (!/Done · 1/.test(doneText) || !/Idle|Done|Ended/.test(doneText)) throw new Error(`Finished list reads ${doneText}`);

    // The card opens the Subagents tab on the child, with its reply and a box to message it.
    await card().click();
    await tabs().first().waitFor({ timeout: 15_000 });
    const detail = page.locator(`${pane} .subagent-detail`);
    await detail.waitFor({ timeout: 15_000 });
    await detail.getByText(CHILD_REPLY).waitFor({ timeout: 45_000 });
    const doneMark = detail.getByRole("img", { name: "Done", exact: true });
    await doneMark.waitFor({ timeout: 45_000 });
    const doneState = await doneMark.evaluate((mark) => {
        const icon = mark.querySelector("svg");
        const style = getComputedStyle(mark);
        return {
            title: mark.title,
            text: mark.textContent,
            flexShrink: style.flexShrink,
            width: mark.getBoundingClientRect().width,
            iconWidth: icon?.getBoundingClientRect().width,
        };
    });
    if (doneState.title !== "Done" || doneState.text !== "" || doneState.flexShrink !== "0" || !doneState.iconWidth || doneState.width < doneState.iconWidth) {
        throw new Error(`The completed status is not a fixed-size Done tick: ${JSON.stringify(doneState)}.`);
    }
    await until("the detail titled by the child", async () => (await detail.locator(".subagent-title").innerText()).includes(DESCRIPTION));
    const box = detail.locator(".subagent-message .composer-input");
    await until("the message box ready", async () => (await box.getAttribute("placeholder")) === "Message this subagent");
    const composerEdges = await page.evaluate(() => {
        const rect = (selector) => {
            const element = document.querySelector(selector);
            if (!element) throw new Error(`Missing ${selector}.`);
            const bounds = element.getBoundingClientRect();
            return { top: bounds.top, bottom: bounds.bottom, width: bounds.width };
        };
        return {
            main: rect('.live-content-layer [data-placement="center"] .session-page .composer-wrap .composer'),
            side: rect('[data-location="rightPane"] .subagent-detail .composer-wrap .composer'),
        };
    });
    if (composerEdges.main.width <= 0 || composerEdges.side.width <= 0) throw new Error("A composer is not visible.");
    for (const edge of ["top", "bottom"]) {
        if (Math.abs(composerEdges.main[edge] - composerEdges.side[edge]) > 0.5) {
            throw new Error(`Composer ${edge}: main ${composerEdges.main[edge]}, side ${composerEdges.side[edge]}.`);
        }
    }
    if ((await detail.locator(".subagent-message .round-button").count()) !== 0) throw new Error("The message box offers to attach files.");
    if ((await tabs().count()) !== 1) throw new Error("Opening the child made a second Subagents tab.");
    const childRequests = requests.filter((entry) => entry.child);
    if (childRequests.length === 0 || !childRequests[0].text.includes(DESCRIPTION)) throw new Error("The child did not receive the description.");

    // A message to the finished child runs a turn of its own; the main session is not asked again.
    const mainBefore = requests.filter((entry) => !entry.child).length;
    await box.fill(MESSAGE);
    await box.press("Enter");
    await detail.getByText(MESSAGE_REPLY).waitFor({ timeout: 45_000 });
    if ((await box.inputValue()) !== "") throw new Error("The message box kept the sent text.");
    const asked = requests.filter((entry) => entry.child && entry.text.includes(MESSAGE));
    if (asked.length !== 1) throw new Error(`The child was asked ${asked.length} times.`);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    if (requests.filter((entry) => !entry.child).length !== mainBefore) throw new Error("The child's answer reached the main session.");

    // The back arrow shows the list, with the finished child under Done.
    await detail.getByRole("button", { name: "Back to subagents" }).click();
    await list.waitFor({ timeout: 15_000 });
    await until("the child under Done", async () => (await list.locator('section[aria-label="Finished subagents"] .subagents-row').count()) === 1);
    if (!(await list.locator('section[aria-label="Finished subagents"] .tasks-heading').innerText()).includes("Done · 1")) throw new Error("The Done heading does not count the child.");
    if (!(await list.locator('section[aria-label="Active subagents"] .tasks-heading').innerText()).includes("Active · 0")) throw new Error("The Active heading does not count the children.");
    if (!(await list.locator('section[aria-label="Active subagents"]').innerText()).includes("No active subagents")) throw new Error("The Active list is not empty.");
    if ((await list.locator('.subagents-row .subagent-list-icon').count()) !== 1) throw new Error("The child row has no agent icon.");
    const row = list.locator(".subagents-row").first();
    if (!(await row.innerText()).includes(DESCRIPTION)) throw new Error(`The row reads "${await row.innerText()}".`);

    // A row opens the same detail again.
    await row.focus();
    await row.press("Enter");
    await detail.getByText(CHILD_REPLY).waitFor({ timeout: 15_000 });
    await detail.getByRole("button", { name: "Back to subagents" }).click();
    await row.click();
    await detail.getByText(CHILD_REPLY).waitFor({ timeout: 15_000 });

    // Closing the tab and opening it from the Session menu shows the list, in the same single tab.
    await page.locator(`${pane} .switcher-close`).first().click();
    await tabs().first().waitFor({ state: "detached" });
    await sessionMenu("Subagents");
    await tabs().first().waitFor({ timeout: 15_000 });
    await list.waitFor({ timeout: 15_000 });
    if ((await list.locator(".subagents-row").count()) !== 1) throw new Error("The menu did not open the list.");
    await sessionMenu("Subagents");
    if ((await tabs().count()) !== 1) throw new Error("The menu opened a second Subagents tab.");

    // The card opens the detail through the same tab even while the list is showing.
    await card().click();
    await detail.getByText(CHILD_REPLY).waitFor({ timeout: 15_000 });
    if ((await tabs().count()) !== 1) throw new Error("The card opened a second Subagents tab.");
    await detail.getByRole("button", { name: "Open chat", exact: true }).click();
    await page.waitForSelector(`.live-content-layer [data-placement="center"] .transcript-scroll[data-session="${childId}"]`);

    console.log("subagents e2e passed");
} catch (error) {
    failed = true;
    console.error(error);
    if (page !== undefined) console.error("Page text:", await page.locator(".app").first().innerText().catch(() => "unreadable"));
} finally {
    heldChild?.response.destroy();
    await trial.cleanup();
    provider.closeAllConnections();
    await new Promise((resolve) => provider.close(resolve));
}
process.exit(failed ? 1 : 0);
