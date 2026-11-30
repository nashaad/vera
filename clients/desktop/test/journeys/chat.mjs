import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { configureFauxHome, until } from "../faux-home.mjs";
import { startMockProvider } from "./mock-provider.mjs";

export async function startChat(ctx, approval = "ask", configure, providerOptions) {
    const provider = await startMockProvider(providerOptions);
    ctx.defer(() => provider.close());
    try {
        await prepareChat(ctx, provider, approval, configure);
        return provider;
    } catch (error) {
        await provider.close();
        throw error;
    }
}

async function prepareChat(ctx, provider, approval, configure) {
    configureFauxHome(ctx.home, Number(new URL(provider.url).port), approval);
    if (configure) await configure();
    const workspace = join(ctx.root, "work");
    mkdirSync(workspace, { recursive: true });
    await ctx.launch();
    await ctx.app.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, workspace);
    const page = ctx.page;
    await page.waitForSelector(".app[data-sessions]", { timeout: 60_000 });
    await page.getByRole("button", { name: /No folder/ }).click();
    await page.getByRole("menuitem", { name: /Open folder/ }).click();
    await page.locator('.context-chips .chip-label:text-is("work")').waitFor({ timeout: 30_000 });
}

export async function send(page, prompt) {
    const input = page.locator(".composer-input");
    await until("idle composer", async () => (await page.locator(".send-button").getAttribute("data-mode")) === "send", 60_000);
    await input.fill(prompt);
    await input.press("Enter");
}
