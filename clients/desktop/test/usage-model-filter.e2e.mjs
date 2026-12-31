import assert from "node:assert/strict";
import { join } from "node:path";
import { SessionStore } from "../../../src/store/session-store.ts";
import { MODIFIER, press, startTrial } from "./trial.mjs";

const ids = [
    "openrouter/openai/gpt-6.1-terra",
    "openrouter/openai/gpt-6.1-luna",
    `provider/${"long-model-name-".repeat(8)}end`,
];
const trial = startTrial();

try {
    const store = await SessionStore.create(join(trial.home, "runtime", "sessions", "usage-model-fixture.jsonl"), {
        sessionId: "usage-model-fixture", cwd: trial.trialRoot,
    });
    await store.appendMessage({ role: "user", content: [{ type: "text", text: "Usage fixture" }] });
    for (const [index, id] of ids.entries()) {
        const slash = id.indexOf("/");
        await store.appendMessage({
            role: "assistant", content: [{ type: "text", text: "Done" }],
            source: { provider: id.slice(0, slash), api: id.slice(0, slash), model: id.slice(slash + 1) },
            usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, reasoningTokens: 0, totalTokens: 2, cost: ids.length - index },
            durationMs: 1, stopReason: "stop",
        });
    }
    const app = await trial.launch();
    const page = await app.firstWindow();
    await page.waitForSelector('.app[data-sessions]', { timeout: 45_000 });
    await trial.waitForHost();
    await press(app, "K", [MODIFIER]);
    await page.getByRole("textbox", { name: "Command palette" }).fill("Usage");
    await page.locator('[data-command="page.usage"]').click();
    const iframe = page.locator('.live-content-layer [data-placement="rightPane"] iframe[title="Usage"]:visible').first();
    await iframe.waitFor({ timeout: 30_000 });
    const frame = await (await iframe.elementHandle()).contentFrame();
    const input = frame.locator('input[role="combobox"][aria-controls="model-filter-list"]');
    try {
        await input.waitFor({ timeout: 30_000 });
    } catch (error) {
        console.error("Usage frame:", frame.url(), await frame.locator("body").innerText().catch(() => "unavailable"));
        throw error;
    }

    for (const width of [600, 320, 200]) {
        await iframe.evaluate((element, value) => element.style.setProperty("width", `${value}px`, "important"), width);
        await input.focus();
        if (await input.getAttribute("aria-expanded") !== "true") await input.press("ArrowDown");
        const options = frame.locator("#model-filter-list").getByRole("option");
        await options.first().waitFor();
        assert.equal(await options.count(), ids.length);
        for (let index = 0; index < ids.length; index += 1) {
            const option = options.nth(index);
            assert.ok((await option.textContent()).includes(ids[index]));
            const layout = await option.evaluate((element) => {
                const style = getComputedStyle(element);
                const menu = element.parentElement.getBoundingClientRect();
                return {
                    transform: style.textTransform,
                    font: style.fontFamily,
                    fontSize: Number.parseFloat(style.fontSize),
                    bodyFontSize: Number.parseFloat(getComputedStyle(document.body).fontSize),
                    wrap: style.overflowWrap,
                    whiteSpace: style.whiteSpace,
                    clipped: element.scrollWidth > element.clientWidth,
                    withinViewport: menu.left >= 0 && menu.right <= innerWidth,
                };
            });
            assert.equal(layout.transform, "none");
            assert.match(layout.font, /mono/i);
            assert.ok(layout.fontSize < layout.bodyFontSize);
            assert.equal(layout.wrap, "anywhere");
            assert.equal(layout.whiteSpace, "normal");
            assert.equal(layout.clipped, false);
            assert.equal(layout.withinViewport, true);
        }
        await input.press("Escape");
    }

    await frame.evaluate(() => document.documentElement.style.setProperty("--vera-font-size-label", "10px"));
    await input.press("ArrowDown");
    assert.equal(await frame.locator("#model-filter-list li").first().evaluate((element) => getComputedStyle(element).fontSize), "10px");
    await input.press("Escape");

    await input.fill("luna");
    assert.equal(await frame.locator("#model-filter-list").getByRole("option").count(), 1);
    await input.press("Enter");
    assert.equal(await input.inputValue(), ids[1]);
    await input.press("ArrowDown");
    assert.equal(await frame.locator("#model-filter-list").getByRole("option").count(), ids.length);
    assert.equal(await input.getAttribute("aria-activedescendant"), "model-option-1");
    await input.press("ArrowDown");
    assert.equal(await input.getAttribute("aria-activedescendant"), "model-option-2");
    await input.press("Enter");
    assert.equal(await input.inputValue(), ids[2]);
    console.log("Usage model filter: names, narrow layout, search and keyboard selection passed.");
} finally {
    await trial.cleanup();
}
