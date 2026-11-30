import assert from "node:assert/strict";

export default async function journey(ctx) {
    await ctx.step("first open", async () => {
        await ctx.launch();
        const page = ctx.page;
        const wizard = page.getByRole("dialog", { name: "Connect a provider" });
        await wizard.waitFor({ state: "visible", timeout: 60000 });
        await wizard.getByRole("textbox", { name: "Search providers" }).waitFor();
        await wizard.getByRole("button", { name: /Custom provider/ }).waitFor();
        const providers = wizard.locator(".provider-wizard-provider-row");
        assert.ok(await providers.count() > 0, "The provider list is empty");
        await ctx.checkWatch();
    });
}
