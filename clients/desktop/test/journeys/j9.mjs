import assert from "node:assert/strict";
import { until } from "../faux-home.mjs";
import { activeCenter, send, startChat } from "./chat.mjs";
import { j9StepNames } from "./j9-steps.mjs";

function skip(ctx, names, reason) {
    for (const name of names) ctx.steps.push({ name, status: "skipped", reason });
}

async function waitIdle(page) {
    await until("turn to finish", async () => await activeCenter(page).locator(".send-button").getAttribute("data-mode") === "send", 60_000);
}

async function settingsUpdates(page) {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.locator('main[data-page="settings"]').waitFor();
    await page.locator(".rail-row", { hasText: "Updates" }).click();
    await page.getByRole("heading", { name: "Updates", exact: true }).waitFor();
}

async function shownVersion(page, version) {
    await settingsUpdates(page);
    const check = page.locator('[data-action="check"]');
    if (await check.isDisabled()) await page.getByRole("group", { name: "New versions" }).getByRole("button", { name: "Ask", exact: true }).click();
    await until("Check now to be enabled", async () => await check.isEnabled(), 30_000);
    await check.click();
    const status = page.locator(".setting", { has: check }).locator(".setting-desc");
    const chip = page.locator('.sidebar-foot [data-item="update"]');
    await until("update check to finish", async () => (await status.innerText()).includes(`Vera ${version} is up to date`) || await chip.isVisible(), 60_000);
    if ((await status.innerText()).includes(`Vera ${version} is up to date`)) return;
    await chip.waitFor({ timeout: 30_000 });
    await chip.click();
    await page.locator('[data-overlay="update"]').getByText(`You have Vera ${version}.`, { exact: true }).waitFor({ timeout: 30_000 });
}

export default async function journey(ctx) {
    const newer = ctx.versions[0];
    const older = ctx.version;
    const prompt = "The crow keeps a chart of the stars.";
    const reply = "The star chart is safe.";
    const draft = "The crow has an unfinished voyage";
    let provider;
    try {
        provider = await startChat(ctx);
        let session;
        const chatted = await ctx.step(j9StepNames[0], async () => {
            provider.enqueue({ userText: prompt, text: reply });
            await send(ctx.page, prompt);
            await ctx.page.getByText(reply, { exact: true }).waitFor({ timeout: 60_000 });
            await waitIdle(ctx.page);
            session = await activeCenter(ctx.page).locator('[data-session][data-phase="attached"]').getAttribute("data-session");
            assert.ok(session, "No attached session was created");
            assert.equal((await ctx.hostIdentity()).build_id, ctx.builds[older]);
        });
        if (!chatted) { skip(ctx, j9StepNames.slice(1), "The chat did not finish"); return; }
        const updated = await ctx.step(j9StepNames[1], async () => {
            await settingsUpdates(ctx.page);
            const check = ctx.page.locator('[data-action="check"]');
            if (await check.isDisabled()) {
                await ctx.page.getByRole("group", { name: "New versions" }).getByRole("button", { name: "Ask", exact: true }).click();
                ctx.notes.add("Update mode changed from Off to Ask because Check now was disabled");
            }
            await check.click();
            const chip = ctx.page.locator('.sidebar-foot [data-item="update"]');
            await chip.waitFor({ timeout: 60_000 });
            await ctx.page.locator(`.session-row[data-session="${session}"]`).click();
            await activeCenter(ctx.page).locator(`.transcript-scroll[data-session="${session}"][data-phase="attached"]`).waitFor({ timeout: 60_000 });
            await activeCenter(ctx.page).locator(".composer-input").fill(draft);
            const exit = await ctx.armProductRelaunch();
            await chip.click();
            await ctx.page.locator('[data-overlay="update"] [data-action="update"]').click();
            const options = await exit();
            assert.ok(options && typeof options === "object", "No relaunch options were recorded");
        });
        if (!updated) { skip(ctx, j9StepNames.slice(2), "The update did not complete"); return; }
        const reopened = await ctx.step(j9StepNames[2], async () => {
            await ctx.launch();
            await activeCenter(ctx.page).locator(`.transcript-scroll[data-session="${session}"][data-phase="attached"]`).waitFor({ timeout: 60_000 });
            await ctx.page.getByText(prompt, { exact: true }).waitFor({ timeout: 60_000 });
            await ctx.page.getByText(reply, { exact: true }).waitFor({ timeout: 60_000 });
            assert.equal(await activeCenter(ctx.page).locator(".composer-input").inputValue(), draft, "The composer draft was not restored");
            assert.equal((await ctx.hostIdentity()).build_id, ctx.builds[newer]);
            provider.enqueue({ userText: draft, text: "The crow sails under new stars." });
            await activeCenter(ctx.page).locator(".composer-input").press("Enter");
            await ctx.page.getByText("The crow sails under new stars.", { exact: true }).waitFor({ timeout: 60_000 });
            await waitIdle(ctx.page);
            await shownVersion(ctx.page, newer);
        });
        if (!reopened) { skip(ctx, j9StepNames.slice(3), "The updated app did not reopen correctly"); return; }
        const rolledBack = await ctx.step(j9StepNames[3], async () => {
            await ctx.quit();
            await ctx.cli(["rollback"]);
        });
        if (!rolledBack) { skip(ctx, j9StepNames.slice(4), "Rollback did not complete"); return; }
        await ctx.step(j9StepNames[4], async () => {
            await ctx.launch();
            assert.equal((await ctx.hostIdentity()).build_id, ctx.builds[older]);
            await ctx.page.locator(`.session-row[data-session="${session}"]`).click({ timeout: 60_000 });
            await activeCenter(ctx.page).locator(`.transcript-scroll[data-session="${session}"][data-phase="attached"]`).waitFor({ timeout: 60_000 });
            await ctx.page.getByText(prompt, { exact: true }).waitFor({ timeout: 60_000 });
            await ctx.page.getByText("The crow sails under new stars.", { exact: true }).waitFor({ timeout: 60_000 });
            provider.enqueue({ userText: "The crow returns to port", text: "The crow returns safely." });
            await send(ctx.page, "The crow returns to port");
            await ctx.page.getByText("The crow returns safely.", { exact: true }).waitFor({ timeout: 60_000 });
            await waitIdle(ctx.page);
            await shownVersion(ctx.page, older);
        });
    } finally {
        if (provider) await provider.close();
    }
}
