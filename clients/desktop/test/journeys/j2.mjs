import assert from "node:assert/strict";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startMockProvider } from "./mock-provider.mjs";
import { activeCenter } from "./chat.mjs";
import { until } from "../faux-home.mjs";

export default async function journey(ctx) {
    let provider;
    try {
        const chat = await ctx.step("chat", async () => {
            const bin = join(ctx.userHome, "crow-bin");
            await mkdir(bin, { recursive: true });
            await writeFile(join(bin, "crow-journey-command"), "#!/bin/sh\nprintf 'crow-path-confirmed\\n'\n");
            await chmod(join(bin, "crow-journey-command"), 0o755);
            await writeFile(join(ctx.userHome, ".zprofile"), 'export PATH="$HOME/crow-bin:$PATH"\n');
            const configPath = join(ctx.home, "config.json");
            const config = JSON.parse(await readFile(configPath, "utf8"));
            config.approval_mode = "ask";
            await writeFile(configPath, JSON.stringify(config));
            provider = await startMockProvider();
            ctx.defer(() => provider.close());
            await ctx.launch();
            const page = ctx.page;
            const wizard = page.locator(".provider-wizard-sheet");
            await wizard.getByRole("button", { name: /Custom provider/ }).click({ timeout: 60000 });
            await wizard.getByLabel("Provider name").fill("crow-local");
            await wizard.getByLabel("Endpoint").fill(provider.url);
            await wizard.getByLabel("API key").fill("crow-key");
            await wizard.getByLabel("API key").press("Enter");
            await wizard.getByRole("radio").first().waitFor({ timeout: 60000 });
            await wizard.getByRole("radio").first().check();
            await wizard.getByRole("button", { name: /^(Check and use|Use this model)$/ }).click();
            await wizard.waitFor({ state: "detached", timeout: 60000 });
            provider.enqueue({ userText: "Where is the crow's treasure?", text: "The crow found the treasure." });
            const input = activeCenter(page).locator(".composer-input");
            await input.fill("Where is the crow's treasure?");
            await input.press("Enter");
            await page.getByText("The crow found the treasure.", { exact: true }).waitFor({ timeout: 60000 });
            await ctx.checkWatch();
        });
        if (!chat) {
            ctx.steps.push({ name: "PATH", status: "skipped", reason: "Chat setup or first reply failed" });
            return;
        }
        await ctx.step("PATH", async () => {
            provider.enqueue(
                { userText: "Run the crow's local command.", toolCalls: [{ id: "call-crow-path", name: "bash", arguments: { command: "crow-journey-command" } }] },
                { toolCallId: "call-crow-path", text: "The crow command finished." },
            );
            const page = ctx.page;
            const input = activeCenter(page).locator(".composer-input");
            await input.fill("Run the crow's local command.");
            await input.press("Enter");
            const card = page.locator('.request-card[data-kind="approval"]');
            const finished = page.getByText("The crow command finished.", { exact: true });
            await card.or(finished).first().waitFor({ timeout: 60000 });
            if (await card.isVisible()) await card.locator('[data-choice="allow_similar"]').click();
            let toolMessage;
            await until("the command result", () => {
                toolMessage = provider.requests.flatMap((request) => request.messages ?? []).findLast((message) => message.role === "tool" && message.tool_call_id === "call-crow-path");
                return toolMessage !== undefined;
            }, 60_000);
            await finished.waitFor({ timeout: 60000 });
            assert.ok(JSON.stringify(toolMessage.content).includes("crow-path-confirmed"), `The command did not return crow-path-confirmed: ${JSON.stringify(toolMessage.content)}`);
            await ctx.checkWatch();
        });
    } finally {
        if (provider) await provider.close();
    }
}
