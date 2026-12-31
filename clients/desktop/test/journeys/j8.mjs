import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "../faux-home.mjs";
import { activeCenter, send, startChat } from "./chat.mjs";

export function expectedProviderFailure(failure, session, message) {
    if (!failure.startsWith("Log error in runtime/")) return false;
    const source = failure.includes(`runtime/sessions/${session}.jsonl:`) || failure.includes(`\"sessionId\":\"${session}\"`);
    const event = /\"type\":\"(?:model_stream_error|turn_finished|message)\"|\"kind\":\"provider_failure\"/.test(failure);
    return source && event && failure.includes(message);
}

async function idle(page) {
    await until("turn to finish", async () => (await activeCenter(page).locator(".send-button").getAttribute("data-mode")) === "send", 120_000);
}

export default async function journey(ctx) {
    let provider;
    try {
        const goodKey = "crow-valid-key";
        provider = await startChat(ctx, "ask", () => {
            const configPath = join(ctx.home, "config.json");
            const config = JSON.parse(readFileSync(configPath, "utf8"));
            config.providers["faux-0"].credential = "api_key";
            writeFileSync(configPath, JSON.stringify(config));
            mkdirSync(join(ctx.home, "machine"), { recursive: true });
            writeFileSync(join(ctx.home, "machine", "auth.json"), JSON.stringify({ schema_version: 2, credentials: { "faux-0": { type: "api_key", key: "crow-invalid-key" } } }), { mode: 0o600 });
        }, { expectedKey: goodKey });
        const prompt = "Remember the crow's safe harbor.";
        let session;
        const recovered = await ctx.step("Wrong key", async () => {
            await send(ctx.page, "Use the wrong key");
            await ctx.page.getByText(/Trial invalid API key/).first().waitFor({ timeout: 60_000 });
            await idle(ctx.page);
            assert.equal(provider.authResults.at(-1), false, "Provider did not reject the supplied key");
            session = await activeCenter(ctx.page).locator('[data-session][data-phase="attached"]').getAttribute("data-session");
            assert.ok(session);
            await ctx.page.getByRole("button", { name: "Settings", exact: true }).click();
            await ctx.page.locator('main[data-page="settings"]').waitFor();
            await ctx.page.locator(".rail-row", { hasText: "Providers" }).click();
            await ctx.page.getByRole("group", { name: "faux-0" }).click();
            const wizard = ctx.page.locator(".provider-wizard-sheet");
            await wizard.getByRole("button", { name: "Replace", exact: true }).click();
            const key = wizard.getByLabel(/API key/);
            await key.fill(goodKey);
            await key.press("Enter");
            await wizard.getByRole("radio").first().waitFor({ timeout: 60_000 });
            await wizard.getByRole("radio").first().check();
            await wizard.getByRole("button", { name: /^(Check and use|Use this model)$/ }).click();
            await wizard.waitFor({ state: "detached", timeout: 60_000 });
            await ctx.page.locator(`.session-row[data-session="${session}"]`).click();
            await activeCenter(ctx.page).locator(`.transcript-scroll[data-session="${session}"][data-phase="attached"]`).waitFor({ timeout: 60_000 });
            provider.enqueue({ userText: prompt, text: "The harbor is safe." });
            await send(ctx.page, prompt);
            await ctx.page.getByText("The harbor is safe.", { exact: true }).waitFor({ timeout: 60_000 });
            assert.equal(provider.authResults.at(-1), true, "Provider did not accept the corrected key");
            await idle(ctx.page);
        }, { expected: (failure) => expectedProviderFailure(failure, session, "Trial invalid API key") });
        if (!recovered) {
            for (const name of ["Provider outage", "Stop host and reconnect", "Forced host termination"]) ctx.steps.push({ name, status: "skipped", reason: "Wrong key recovery failed" });
            return;
        }
        await ctx.step("Provider outage", async () => {
            await provider.offline();
            try {
                await send(ctx.page, "The provider is offline");
                await ctx.page.getByText(/connection|fetch failed|unavailable|ECONNREFUSED/i).first().waitFor({ timeout: 120_000 });
                await idle(ctx.page);
            } finally {
                await provider.online();
            }
            provider.enqueue({ userText: "The provider is online", text: "The provider is back." });
            await send(ctx.page, "The provider is online");
            await ctx.page.getByText("The provider is back.", { exact: true }).waitFor({ timeout: 60_000 });
            await idle(ctx.page);
        }, { expected: (failure) => expectedProviderFailure(failure, session, "ECONNREFUSED: Unable to connect.") });
        await ctx.step("Stop host and reconnect", async () => {
            await ctx.stopHost();
            await ctx.quit();
            await ctx.launch();
            await ctx.page.locator(`.session-row[data-session="${session}"]`).click({ timeout: 60_000 });
            await activeCenter(ctx.page).locator(`.transcript-scroll[data-session="${session}"][data-phase="attached"]`).waitFor({ timeout: 60_000 });
            await ctx.page.getByText(prompt, { exact: true }).waitFor({ timeout: 60_000 });
            await ctx.page.getByText("The harbor is safe.", { exact: true }).waitFor({ timeout: 60_000 });
            provider.enqueue({ userText: "After the host returns", text: "The crow is still here." });
            await send(ctx.page, "After the host returns");
            await ctx.page.getByText("The crow is still here.", { exact: true }).waitFor({ timeout: 60_000 });
            await idle(ctx.page);
        });
        if (!Object.hasOwn(process.env, "CI")) {
            ctx.steps.push({ name: "Forced host termination", status: "skipped", reason: "Runs only in CI" });
        } else {
            await ctx.step("Forced host termination", async () => {
                await ctx.killHost();
                await ctx.quit();
                await ctx.launch();
                await ctx.page.locator(`.session-row[data-session="${session}"]`).click({ timeout: 60_000 });
                await activeCenter(ctx.page).locator(`.transcript-scroll[data-session="${session}"][data-phase="attached"]`).waitFor({ timeout: 60_000 });
                await ctx.page.getByText(prompt, { exact: true }).waitFor({ timeout: 60_000 });
                await ctx.page.getByText("The harbor is safe.", { exact: true }).waitFor({ timeout: 60_000 });
                provider.enqueue({ userText: "After the storm", text: "The crow survived the storm." });
                await send(ctx.page, "After the storm");
                await ctx.page.getByText("The crow survived the storm.", { exact: true }).waitFor({ timeout: 60_000 });
                await idle(ctx.page);
            });
        }
    } finally {
        if (provider) await provider.close();
    }
}
