import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "../faux-home.mjs";
import { activeCenter, send, startChat } from "./chat.mjs";

export default async function journey(ctx) {
    let provider;
    try {
        const once = join(ctx.root, "work", "once.txt");
        provider = await startChat(ctx, "ask", () => {
            const path = join(ctx.home, "config.json");
            const config = JSON.parse(readFileSync(path, "utf8"));
            config.permission_rules = [{ when: { verb: "write", path: once }, then: "ask" }];
            writeFileSync(path, JSON.stringify(config));
        });
        const outside = join(ctx.root, "outside");
        mkdirSync(outside, { recursive: true });
        const card = ctx.page.locator('.request-card[data-kind="approval"]:has([data-choice])');
        async function run(label, path, choice, expectFile) {
            const prompt = `Crow ${label}`;
            const call = `call-${label}`;
            const tool = label === "once"
                ? { name: "write", arguments: { path, content: "Crow treasure.\n" } }
                : { name: "bash", arguments: { command: `touch '${path}'` } };
            provider.enqueue(
                { userText: prompt, toolCalls: [{ id: call, ...tool }] },
                { toolCallId: call, text: `Crow ${label} complete.` },
            );
            await send(ctx.page, prompt);
            if (choice) {
                await card.waitFor({ timeout: 60_000 });
                if (choice === "deny") await card.locator(".request-close").click();
                else await card.locator(`[data-choice="${choice}"]`).click();
            }
            await ctx.page.getByText(`Crow ${label} complete.`, { exact: true }).waitFor({ timeout: 60_000 });
            await until(`${label} turn finished`, async () => (await activeCenter(ctx.page).locator(".send-button").getAttribute("data-mode")) === "send", 60_000);
            assert.equal(existsSync(path), expectFile, `${label} file state`);
            if (!choice) assert.equal(await card.count(), 0, "Session approval requested again");
        }
        const denied = join(outside, "denied.txt");
        const session = join(outside, "session.txt");
        const deniedOk = await ctx.step("Deny", () => run("deny", denied, "deny", false));
        if (!deniedOk) {
            for (const name of ["Allow once", "Allow for session", "Session permission persists"]) ctx.steps.push({ name, status: "skipped", reason: "Deny step failed" });
            return;
        }
        const onceOk = await ctx.step("Allow once", () => run("once", once, "allow_once", true));
        if (!onceOk) {
            for (const name of ["Allow for session", "Session permission persists"]) ctx.steps.push({ name, status: "skipped", reason: "Allow once step failed" });
            return;
        }
        const allowed = await ctx.step("Allow for session", () => run("session", session, "allow_similar", true));
        if (allowed) {
            rmSync(session);
            await ctx.step("Session permission persists", () => run("repeat", session, undefined, true));
        } else ctx.steps.push({ name: "Session permission persists", status: "skipped", reason: "Session permission was not granted" });
    } finally {
        if (provider) await provider.close();
    }
}
