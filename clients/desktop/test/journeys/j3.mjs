import { createServer } from "node:http";
import { configureFauxHome, until } from "../faux-home.mjs";
import { activeCenter, modelBrowser, openModelBrowser } from "./chat.mjs";

async function visitTabs(ctx, scope, prefix) {
    const page = ctx.page;
    const selectors = ['.customize-seg button', '[role="tab"]'];
    for (const selector of selectors) {
        const tabs = await scope.locator(selector).evaluateAll((nodes) => nodes.map((node, index) => ({
            index, name: (node.getAttribute("aria-label") || node.textContent || "").trim().replace(/\s*\d+\s*$/, ""),
            selectable: ["aria-selected", "data-on", "aria-pressed"].some((name) => node.hasAttribute(name)),
        })));
        for (const tab of tabs) {
            await ctx.step(`${prefix} > ${tab.name || tab.index + 1}${tab.selectable ? "" : " (clicked only)"}`, async () => {
                const target = scope.locator(selector).nth(tab.index);
                await target.click({ timeout: 10_000 });
                if (tab.selectable) {
                    await until("the tab to be selected", async () => {
                        const selected = await target.getAttribute("aria-selected");
                        const on = await target.getAttribute("data-on");
                        const pressed = await target.getAttribute("aria-pressed");
                        return selected === "true" || on === "true" || pressed === "true";
                    }, 10_000);
                }
                if (prefix === "Models" && tab.name.startsWith("Defaults")) {
                    await scope.locator(".slot-row, .defaults-notice").first().waitFor({ timeout: 20_000 });
                }
                if (await scope.locator(".defaults-notice").count()) {
                    const notice = await scope.locator(".defaults-notice").first().innerText();
                    await ctx.checkWatch();
                    throw new Error(notice);
                }
                await ctx.checkWatch();
            });
        }
    }
}

export default async function journey(ctx) {
    const provider = createServer((request, response) => {
        request.resume();
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: [{ id: "crow-0" }] }));
    });
    await new Promise((resolve, reject) => {
        provider.once("error", reject);
        provider.listen(0, "127.0.0.1", resolve);
    });
    ctx.defer(async () => {
        provider.closeAllConnections();
        if (provider.listening) await new Promise((resolve) => provider.close(resolve));
    });
    try {
        configureFauxHome(ctx.home, provider.address().port);
        await ctx.launch();
        const page = ctx.page;
        await page.waitForSelector('.app[data-sessions]', { timeout: 45_000 });
        await until("host attachment", async () => (await page.locator('.sidebar-foot [data-item="state"]').innerText()).includes("Attached"), 45_000);
        const sidebar = page.locator('nav.sidebar-nav .nav-row[data-page], .sidebar-foot [data-page]');
        const liveLayout = (await page.locator(".live-content-layer").count()) > 0;
        const required = liveLayout
            ? [
                'nav.sidebar-nav [data-page="home"]',
                "nav.sidebar-nav [data-extension-page]",
                'nav.sidebar-nav [data-page="library"]',
                'nav.sidebar-nav [data-page="arc"]',
            ]
            : [
                'nav.sidebar-nav [data-page="home"]',
                'nav.sidebar-nav [data-extension-page="/x/vera.artifacts/artifacts"]',
            ];
        await until("sidebar pages", async () => {
            for (const selector of required) {
                if ((await page.locator(selector).count()) === 0) return false;
            }
            return true;
        }, 45_000);
        const pages = await sidebar.evaluateAll((nodes) => nodes.map((node) => ({
            id: node.getAttribute("data-page"),
            extension: node.getAttribute("data-extension-page"),
            name: (node.getAttribute("aria-label") || node.textContent || node.getAttribute("title") || "").trim(),
        })));
        if (pages.length === 0) throw new Error("No sidebar pages were listed");
        for (const entry of pages) {
            const label = entry.name || entry.id;
            const opened = await ctx.step(label, async () => {
                const candidates = await sidebar.count();
                let found = false;
                for (let i = 0; i < candidates; i += 1) {
                    const item = sidebar.nth(i);
                    if (await item.getAttribute("data-page") !== entry.id || await item.getAttribute("data-extension-page") !== entry.extension) continue;
                    await item.click({ timeout: 10_000 });
                    found = true;
                    break;
                }
                if (!found) throw new Error(`Sidebar entry ${label} disappeared`);
                if (entry.id === "help") {
                    await page.locator('[data-location="rightPane"]').waitFor({ timeout: 10_000 });
                } else {
                    const kind = entry.id === "arc" ? "arcHome" : entry.id;
                    await page.locator(`main[data-page="${kind}"]`).waitFor({ timeout: 10_000 });
                    await activeCenter(page).waitFor({ timeout: 10_000 });
                }
                await ctx.checkWatch();
            });
            if (!opened || entry.id === "help") continue;
            const body = activeCenter(page);
            if (entry.id === "settings") {
                const rail = body.locator(".settings-rail");
                const rows = rail.locator('.rail-row:not([aria-label="Search settings"])');
                const sections = await rows.evaluateAll((nodes) => nodes.map((node) =>
                    (node.getAttribute("aria-label") || node.textContent || "").trim()));
                for (const section of sections) {
                    await ctx.step(`${label} > ${section}`, async () => {
                        const item = rail.getByRole("button", { name: section, exact: true });
                        await item.click({ timeout: 10_000 });
                        await until("settings section selected", async () => await item.getAttribute("aria-current") === "page", 10_000);
                        await visitTabs(ctx, body, `${label} > ${section}`);
                        await ctx.checkWatch();
                    });
                }
            }
            await visitTabs(ctx, body, label);
        }
        const models = await ctx.step("Models", async () => {
            await page.locator('nav.sidebar-nav [data-page="home"]').click();
            const modelPill = activeCenter(page).locator(".home-composer .model-pill");
            await until("model pill", async () => /crow/i.test(await modelPill.innerText()));
            await modelPill.click();
            await openModelBrowser(page);
        });
        if (models) await visitTabs(ctx, modelBrowser(page), "Models");
    } finally {
        provider.closeAllConnections();
        if (provider.listening) await new Promise((resolve, reject) => provider.close((error) => error ? reject(error) : resolve()));
    }
}
