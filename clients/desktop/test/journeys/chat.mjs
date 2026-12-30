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

// Current builds portal pages into the live-content layer; Library and a tabless New Chat are drawn in main.
// The older layout draws the active page directly in main and keeps a hidden New Chat beside it.
const CENTER = [
    '.app:has(.live-content-layer) .live-content-layer [data-placement="center"]:not([hidden])',
    '.app:has(.live-content-layer) main[data-page="library"] .library-page',
    '.app:has(.live-content-layer) main .location-body > .page-scroll .home',
    '.app:not(:has(.live-content-layer)) main[data-page] > :not(.home-retained)',
    '.app:not(:has(.live-content-layer)) main[data-page] > .home-retained:not([hidden])',
].join(", ");

export function activeCenter(page) {
    return page.locator(CENTER);
}

export function modelBrowser(page) {
    return page.locator(".models-sheet, .models-settings-browser");
}

export async function openModelBrowser(page) {
    await page.getByRole("button", { name: /^(All models|More models)/ }).click();
    const browser = modelBrowser(page);
    await browser.waitFor({ timeout: 10_000 });
    return browser;
}

export async function send(page, prompt) {
    const center = activeCenter(page);
    const input = center.locator(".composer-input");
    await until("idle composer", async () => (await center.locator(".send-button").getAttribute("data-mode")) === "send", 60_000);
    await input.fill(prompt);
    await input.press("Enter");
}
