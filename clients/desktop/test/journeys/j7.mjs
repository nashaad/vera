import assert from "node:assert/strict";
import { until } from "../faux-home.mjs";
import { activeCenter, send, startChat } from "./chat.mjs";

export default async function journey(ctx) {
    let provider;
    let gate;
    try {
        provider = await startChat(ctx);
        const prompt = "The crow sails through a storm.";
        gate = provider.gate();
        provider.enqueue({ userText: prompt, chunks: ["The crow", " returned safely."], gate, gateAfter: "The crow" });
        let session;
        const started = await ctx.step("Quit during a turn", async () => {
            await send(ctx.page, prompt);
            await ctx.page.getByText("The crow", { exact: true }).first().waitFor({ timeout: 60_000 });
            await Promise.race([gate.blocked, new Promise((_, reject) => {
                const timer = setTimeout(() => reject(new Error("Stream did not reach its gate")), 60_000);
                timer.unref();
            })]);
            session = await activeCenter(ctx.page).locator('[data-session][data-phase="attached"]').getAttribute("data-session");
            assert.ok(session, "No attached session was created");
            assert.notEqual(await activeCenter(ctx.page).locator(".send-button").getAttribute("data-mode"), "send", "Turn finished before quit");
            await ctx.quit();
            gate.release();
        });
        if (!started) {
            ctx.steps.push({ name: "Reopen and verify", status: "skipped", reason: "The turn could not be closed while running" });
            return;
        }
        await ctx.step("Reopen and verify", async () => {
            await ctx.launch();
            await ctx.page.locator(`.session-row[data-session="${session}"]`).click({ timeout: 60_000 });
            await activeCenter(ctx.page).locator(`.transcript-scroll[data-session="${session}"][data-phase="attached"]`).waitFor({ timeout: 60_000 });
            await ctx.page.getByText(prompt, { exact: true }).waitFor({ timeout: 60_000 });
            const reply = ctx.page.getByText("The crow returned safely.", { exact: true });
            await reply.waitFor({ timeout: 60_000 });
            assert.equal(await reply.count(), 1, "The reply appeared more than once");
            await until("turn to finish", async () => (await activeCenter(ctx.page).locator(".send-button").getAttribute("data-mode")) === "send", 60_000);
            provider.enqueue({ userText: "The next voyage", text: "The crow sails again." });
            await send(ctx.page, "The next voyage");
            await ctx.page.getByText("The crow sails again.", { exact: true }).waitFor({ timeout: 60_000 });
        });
    } finally {
        gate?.release();
        if (provider) await provider.close();
    }
}
