import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { configureFauxHome, until } from "../faux-home.mjs";
import { activeCenter, openModelBrowser } from "./chat.mjs";

const raven = {
    id: "crow-1", label: "Raven", context_window: 32000, tool_support: true,
    levels: [{ id: "low", label: "Low" }], default_level: "low",
    pricing: { input: 2, output: 8 },
};

async function openDefaults(page) {
    await page.waitForSelector('.app[data-sessions]', { timeout: 45_000 });
    // A relaunch restores the Settings tab; New Chat holds the model pill.
    await page.locator('nav.sidebar-nav [data-page="home"]').click();
    const modelPill = activeCenter(page).locator(".home-composer .model-pill");
    await until("model pill", async () => /crow|raven/i.test(await modelPill.innerText()));
    await modelPill.click();
    await openModelBrowser(page);
    await page.locator(".models-tab", { hasText: "Defaults" }).click();
    await page.locator('.slot-row-name:text-is("Compaction")').waitFor({ timeout: 20_000 });
}

function row(page, name) {
    return page.locator(".slot-row", { has: page.locator(".slot-row-name", { hasText: new RegExp(`^${name}$`) }) });
}

export default async function journey(ctx) {
    const provider = createServer((request, response) => {
        if (request.method === "GET" && request.url?.endsWith("/models")) {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify({ data: [{ id: "crow-0" }, { id: "crow-1" }] }));
            return;
        }
        request.resume();
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ id: "reply", choices: [{ index: 0, message: { role: "assistant", content: "Crow" }, finish_reason: "stop" }] }));
    });
    await new Promise((resolve, reject) => {
        provider.once("error", reject);
        provider.listen(0, "127.0.0.1", resolve);
    });
    try {
        configureFauxHome(ctx.home, provider.address().port, "auto", [raven]);
        await ctx.launch();
        const opened = await ctx.step("Models > Defaults", async () => openDefaults(ctx.page));
        if (!opened) {
            for (const name of ["Change Compaction", "Assign one model to all", "Relaunch and verify assignments"]) {
                ctx.steps.push({ name, status: "skipped", reason: "Models Defaults did not open" });
            }
            return;
        }
        const changed = await ctx.step("Change Compaction", async () => {
            await row(ctx.page, "Compaction").locator(".slot-btn").click();
            const picker = ctx.page.locator(".slot-picker");
            await picker.locator("input").fill("raven");
            await picker.locator(".slot-pick-effort", { hasText: "Low" }).click();
            await until("Compaction assigned to Raven", () => {
                const config = JSON.parse(readFileSync(join(ctx.home, "config.json"), "utf8"));
                const entry = config.model_assignments?.compaction?.models?.[0];
                return entry?.provider === "faux-0" && entry.model === "crow-1" && entry.reasoning_effort === "low";
            });
            await until("Raven shown on Compaction", async () => (await row(ctx.page, "Compaction").innerText()).includes("Raven"));
            await picker.waitFor({ state: "detached", timeout: 15_000 });
        });
        if (!changed) {
            for (const name of ["Assign one model to all", "Relaunch and verify assignments"]) {
                ctx.steps.push({ name, status: "skipped", reason: "Compaction assignment did not complete" });
            }
            return;
        }
        const assigned = await ctx.step("Assign one model to all", async () => {
            const button = row(ctx.page, "Assign one model to all").locator(".slot-btn");
            await button.scrollIntoViewIfNeeded();
            await ctx.page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            await button.click();
            const picker = ctx.page.locator(".slot-picker");
            await picker.locator("input").fill("raven");
            await picker.locator(".slot-pick", { hasText: "Raven" }).click();
            await until("all assignments in config", () => {
                const slots = JSON.parse(readFileSync(join(ctx.home, "config.json"), "utf8")).model_assignments;
                return ["reviewer", "compaction", "subagents"].every((id) =>
                    slots?.[id]?.models?.[0]?.provider === "faux-0" && slots[id].models[0].model === "crow-1");
            });
        });
        if (!assigned) {
            ctx.steps.push({ name: "Relaunch and verify assignments", status: "skipped", reason: "Assign all did not complete" });
            return;
        }
        await ctx.step("Relaunch and verify assignments", async () => {
            await ctx.relaunch();
            await openDefaults(ctx.page);
            for (const name of ["Classifier", "Compaction"]) {
                await until(`${name} shows Raven`, async () => (await row(ctx.page, name).innerText()).includes("Raven"));
            }
            await until("subagents show Raven", async () => (await ctx.page.locator(".sub-list").innerText()).includes("Raven"));
            const slots = JSON.parse(readFileSync(join(ctx.home, "config.json"), "utf8")).model_assignments;
            for (const id of ["reviewer", "compaction", "subagents"]) {
                const entry = slots?.[id]?.models?.[0];
                if (entry?.provider !== "faux-0" || entry.model !== "crow-1") throw new Error(`${id} did not retain Raven`);
            }
        });
    } finally {
        provider.closeAllConnections();
        await new Promise((resolve, reject) => provider.close((error) => error ? reject(error) : resolve()));
    }
}
