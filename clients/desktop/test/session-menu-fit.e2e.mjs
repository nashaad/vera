// A sidebar row near the bottom of a short, zoomed window opens its menu fully inside the window,
// from the row's "..." button and from a right click, and the arrow keys bring its last item into view.

import { createServer } from "node:http";

import { configureFauxHome, streamChunk } from "./faux-home.mjs";
import { MODIFIER, press, startTrial } from "./trial.mjs";

const provider = createServer((request, response) => {
    if (request.method === "GET" && request.url.endsWith("/models")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: [{ id: "crow-0" }] }));
        return;
    }
    let raw = "";
    request.on("data", (part) => { raw += part; });
    request.on("end", () => {
        const body = JSON.parse(raw);
        const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
        if (body.stream === false) {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify({ id: "reply", model: body.model, choices: [{ index: 0, message: { role: "assistant", content: "Counted." }, finish_reason: "stop" }], usage }));
            return;
        }
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(streamChunk(body.model, { content: "Counted." }));
        response.write(`data: ${JSON.stringify({ id: "reply", object: "chat.completion.chunk", model: body.model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage })}\n\n`);
        response.end("data: [DONE]\n\n");
    });
});

const trial = startTrial();
let failed = false;
let page;
let hostPid;
try {
    await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
    configureFauxHome(trial.home, provider.address().port);
    const app = await trial.launch();
    page = await app.firstWindow();
    await page.waitForSelector('.app[data-sessions="0"]', { timeout: 45_000 });
    hostPid = await trial.waitForHost();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(900, 480));
    // Zoom 2 shrinks the viewport below the menu's height.
    await app.evaluate(({ BrowserWindow }, zoom) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(zoom), 2);

    const prompts = ["one", "two", "three"];
    for (const [index, prompt] of prompts.entries()) {
        if (index > 0) await press(app, "N", [MODIFIER]);
        const composer = page.locator(".home-composer .composer-input");
        await composer.waitFor({ timeout: 15_000 });
        await composer.fill(prompt);
        await composer.press("Enter");
        await page.waitForFunction((count) => document.querySelectorAll(".session-row").length >= count, index + 1, { timeout: 30_000 });
    }
    const inside = async (label) => {
        const menu = page.getByRole("menu");
        await menu.waitFor({ timeout: 10_000 });
        await page.waitForTimeout(200);
        const result = await menu.evaluate((element) => {
            const box = element.getBoundingClientRect();
            return { top: box.top, left: box.left, bottom: box.bottom, right: box.right, width: innerWidth, height: innerHeight };
        });
        console.log(`session menu fit: ${label} ${JSON.stringify(result)}`);
        await page.screenshot({ path: process.env.MENU_SHOT_PREFIX ? `${process.env.MENU_SHOT_PREFIX}-${label}.png` : undefined });
        if (result.top < 0 || result.left < 0 || result.bottom > result.height || result.right > result.width) throw new Error(`The ${label} menu leaves the window`);
        await page.keyboard.press("ArrowUp");
        await page.waitForTimeout(100);
        const lastItem = await menu.evaluate((element) => {
            const item = element.querySelector('[data-focused="true"]').getBoundingClientRect();
            const box = element.getBoundingClientRect();
            return { top: item.top, bottom: item.bottom, menuTop: box.top, menuBottom: box.bottom };
        });
        console.log(`session menu fit: ${label} last item ${JSON.stringify(lastItem)}`);
        if (lastItem.top < lastItem.menuTop || lastItem.bottom > lastItem.menuBottom) throw new Error(`The ${label} menu's last item stays out of view`);
        await page.keyboard.press("Escape");
        await menu.waitFor({ state: "detached" });
    };

    const last = page.locator(".session-item").last();
    await last.hover();
    await last.locator(".session-more").click();
    await inside("button");
    await last.locator(".session-line").click({ button: "right" });
    await inside("rightclick");
    console.log("session menu fit e2e passed");
} catch (error) {
    failed = true;
    console.error(error);
    if (page !== undefined) console.error("Page text:", await page.locator(".app").first().innerText().catch(() => "unreadable"));
} finally {
    await trial.cleanup();
    provider.closeAllConnections();
    await new Promise((resolve) => provider.close(resolve));
    if (hostPid !== undefined) {
        try {
            process.kill(hostPid, 0);
            console.error(`Trial host ${hostPid} is still running`);
            failed = true;
        } catch (error) {
            if (error.code !== "ESRCH") throw error;
            console.log(`session menu fit: trial host ${hostPid} exited`);
        }
    }
}
process.exit(failed ? 1 : 0);
