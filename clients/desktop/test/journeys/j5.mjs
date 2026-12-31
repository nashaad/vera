import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "../faux-home.mjs";
import { activeCenter, startChat } from "./chat.mjs";

function fixture(ctx, name, collision = false) {
    const folder = join(ctx.root, name);
    mkdirSync(join(folder, "skills", "sail"), { recursive: true });
    writeFileSync(join(folder, "plugin.json"), JSON.stringify({
        $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name, version: "1.0.0",
        ...(collision ? { extensions: { "dev.vera": { extension: "./dev.vera/host" } } } : {}),
    }));
    writeFileSync(join(folder, "skills", "sail", "SKILL.md"), "---\nname: sail\ndescription: Sail with the crow\n---\nCount the crow's gold coins.\n");
    if (collision) {
        const host = join(folder, "dev.vera", "host");
        mkdirSync(host, { recursive: true });
        writeFileSync(join(host, "vera.extension.json"), JSON.stringify({ id: "vera.help", sdk: "1", version: "1.0.0", entrypoint: "extension.ts", capabilities: [] }));
        writeFileSync(join(host, "extension.ts"), "export default {};\n");
    }
    return folder;
}

async function choose(ctx, path) {
    await ctx.app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }); }, path);
}

async function openPlugins(page) {
    await page.locator('[data-page="customize"]').first().click();
    await page.locator('main[data-page="customize"]').waitFor({ timeout: 15_000 });
    await page.locator('.plugins-tabs').getByRole('tab', { name: 'Plugins' }).click();
}

async function requestPreview(ctx, path) {
    await choose(ctx, path);
    await ctx.page.getByRole("button", { name: "Add", exact: true }).click();
    await ctx.page.getByRole("menuitem", { name: /Install a plugin…/ }).click();
}

async function preview(ctx, path) {
    await requestPreview(ctx, path);
    await until("plugin preview or refusal", async () => {
        if (await ctx.page.locator('[data-overlay="plugin-install"]').isVisible()) return true;
        const notice = await ctx.page.locator('[role="alert"]').allTextContents();
        const refusal = notice.find((text) => /could not read that plugin folder/i.test(text));
        if (refusal) throw new Error(refusal.trim());
        return false;
    }, 20_000);
}

export default async function journey(ctx) {
    let provider;
    try {
        provider = await startChat(ctx, "auto");
        const plugin = fixture(ctx, "crow-pack");
        const collision = fixture(ctx, "crow-conflict", true);
        const theme = join(ctx.root, "pirate-crow.json");
        writeFileSync(theme, JSON.stringify({ name: "Pirate Crow", type: "dark", colors: { "editor.background": "#10131a", "sideBar.background": "#0c0f15", foreground: "#d7dae0" } }));
        const installed = await ctx.step("Install plugin", async () => {
            await openPlugins(ctx.page);
            await preview(ctx, plugin);
            await ctx.page.locator('[data-overlay="plugin-install"]').getByRole("button", { name: "Install", exact: true }).click();
            await ctx.page.locator('.toast-text', { hasText: "Installed Crow Pack" }).waitFor({ timeout: 30_000 });
            assert.ok(existsSync(join(ctx.home, "plugins", "crow-pack")));
        });
        if (installed) {
            await ctx.step("Use plugin skill", async () => {
                await ctx.page.locator(".plugins-tabs").getByRole("tab", { name: "Skills" }).click();
                const row = ctx.page.locator('.plugin-row[data-name="sail"]').first();
                await row.locator(".plugin-row-main").click();
                await ctx.page.locator('[data-overlay="plugin-detail"] [data-plugin-try]').click();
                const input = activeCenter(ctx.page).locator(".composer-input");
                await until("skill in composer", async () => (await input.inputValue()) === "/sail");
                provider.enqueue({ userText: "Prepare the crow.", text: "The crow is ready." });
                await input.fill("Prepare the crow.");
                await input.press("Enter");
                await ctx.page.getByText("The crow is ready.", { exact: true }).waitFor({ timeout: 60_000 });
                await until("idle composer", async () => (await activeCenter(ctx.page).locator(".send-button").getAttribute("data-mode")) === "send", 60_000);
                provider.enqueue(
                    { userText: "/sail", toolCalls: [{ id: "read-sail", name: "read", arguments: { path: join(ctx.home, "plugins/crow-pack/skills/sail/SKILL.md"), offset: 1, limit: 100 } }] },
                    { toolCallId: "read-sail", text: "The crow counted the coins." },
                );
                await input.fill("/sail");
                await activeCenter(ctx.page).locator('.send-button[data-mode="send"]').click();
                await ctx.page.getByText("The crow counted the coins.", { exact: true }).waitFor({ timeout: 60_000 });
                const tool = provider.requests.flatMap((request) => request.messages ?? []).find((message) => message.role === "tool" && message.tool_call_id === "read-sail");
                assert.ok(JSON.stringify(tool?.content).includes("Count the crow's gold coins"), "Skill instructions did not reach the provider");
            });
            await ctx.step("Disable plugin", async () => {
                await ctx.cli(["plugin", "disable", "crow-pack"]);
                await openPlugins(ctx.page);
                await ctx.page.getByRole("button", { name: "Reload", exact: true }).click();
                await ctx.page.locator('.plugin-row[data-kind="plugins"][data-name="crow-pack"] .plugin-row-off').waitFor({ timeout: 20_000 });
            });
            await ctx.step("Remove plugin", async () => {
                await ctx.cli(["plugin", "remove", "crow-pack"]);
                assert.equal(existsSync(join(ctx.home, "plugins", "crow-pack")), false);
            });
            await ctx.step("Refuse included extension id", async () => {
                await openPlugins(ctx.page);
                await requestPreview(ctx, collision);
                await ctx.page.getByText("Host extension id vera.help is already used by a core extension.", { exact: true }).first().waitFor({ timeout: 30_000 });
                assert.equal(existsSync(join(ctx.home, "plugins", "crow-conflict")), false);
            }, { expected: /^Notice: Host extension id vera\.help is already used by a core extension\.$/ });
        } else {
            for (const name of ["Use plugin skill", "Disable plugin", "Remove plugin", "Refuse included extension id"]) {
                ctx.steps.push({ name, status: "skipped", reason: "Plugin install failed" });
            }
        }
        await ctx.step("Import theme", async () => {
            await ctx.page.keyboard.press("Escape");
            await ctx.page.locator('[data-page="settings"]').first().click();
            await ctx.page.locator('.settings-rail .rail-row', { hasText: "Appearance" }).click();
            await choose(ctx, theme);
            await ctx.page.locator('[data-extension-command="vera.vscode-theme-import.import"]').click();
            await ctx.page.locator('[data-import-ok="true"]', { hasText: "Pirate Crow" }).waitFor({ timeout: 30_000 });
            const saved = join(ctx.home, "machine/desktop/extensions/imported.pirate-crow/themes/pirate-crow.json");
            assert.equal(JSON.parse(readFileSync(saved, "utf8")).name, "Pirate Crow");
        });
    } finally {
        if (provider) await provider.close();
    }
}
