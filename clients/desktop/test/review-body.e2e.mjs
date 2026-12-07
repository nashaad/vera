// Review body layout trial: a session whose last turn edited a file, then the Review tab's
// diff scroller and first diff header measured in the right pane and in the center.
// Run: node clients/desktop/test/review-body.e2e.mjs

import { mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

import { configureFauxHome, streamChunk, until } from "./faux-home.mjs";
import { startTrial } from "./trial.mjs";

const BUILT = "The nest is built.";
let calls = 0;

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
        const messages = body.messages ?? [];
        if (body.stream === false) {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify({
                id: "reply", model: body.model,
                choices: [{ index: 0, message: { role: "assistant", content: "Crow notes" }, finish_reason: "stop" }],
                usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
            }));
            return;
        }
        const lastUser = messages.findLastIndex((message) => message.role === "user");
        const results = messages.slice(lastUser + 1).filter((message) => message.role === "tool").length;
        response.writeHead(200, { "content-type": "text/event-stream" });
        if (results === 0) {
            calls += 1;
            const input = { path: "nest.txt", content: "twigs\nmud\nfeathers\n" };
            response.write(streamChunk(body.model, {
                role: "assistant",
                tool_calls: [{ index: 0, id: `call-${calls}`, type: "function", function: { name: "write", arguments: JSON.stringify(input) } }],
            }, "tool_calls"));
        } else {
            response.write(streamChunk(body.model, { role: "assistant", content: BUILT }, "stop"));
        }
        response.end("data: [DONE]\n\n");
    });
});

const trial = startTrial();
let page;
let failed = false;
const check = (condition, message) => { if (!condition) throw new Error(message); };

// The measured box of the Review body, its diff scroller and the first diff header, in one placement.
async function reviewBox(placement) {
    return page.evaluate((placement) => {
        const live = [...document.querySelectorAll(`.live-content[data-placement="${placement}"]`)]
            .find((node) => node.querySelector(".review") !== null && node.getBoundingClientRect().height > 0) ?? null;
        const review = live?.querySelector(".review") ?? null;
        const body = review?.closest(".view-body") ?? null;
        const style = body === null ? null : getComputedStyle(body);
        const diff = review?.querySelector(".review-diffs") ?? null;
        const container = diff?.querySelector("diffs-container") ?? null;
        const header = container?.shadowRoot?.querySelector("[data-diffs-header], [data-header]") ?? container;
        const box = (node) => {
            if (node === null || node === undefined) return null;
            const rect = node.getBoundingClientRect();
            const round = (value) => Math.round(value * 10) / 10;
            return { top: round(rect.top), left: round(rect.left), width: round(rect.width), height: round(rect.height), bottom: round(rect.bottom) };
        };
        return {
            body: box(body),
            bodyStyle: style === null ? null : {
                display: style.display, flexDirection: style.flexDirection, overflow: style.overflow,
                paddingTop: style.paddingTop, paddingBottom: style.paddingBottom,
            },
            review: box(review),
            diff: box(diff),
            header: box(header),
            diffScrollHeight: diff?.scrollHeight ?? null,
            diffClientHeight: diff?.clientHeight ?? null,
        };
    }, placement);
}

async function reviewBody(placement, label) {
    const boxes = await reviewBox(placement);
    console.log(`Review body in the ${label}:`, JSON.stringify(boxes));
    return { boxes, label };
}

function checkReviewBody({ boxes, label }) {
    check(boxes.bodyStyle !== null && boxes.bodyStyle.display === "flex" && boxes.bodyStyle.flexDirection === "column"
        && boxes.bodyStyle.overflow === "hidden" && boxes.bodyStyle.paddingTop === "0px" && boxes.bodyStyle.paddingBottom === "0px",
        `Review's body style is wrong in the ${label}: ${JSON.stringify(boxes.bodyStyle)}`);
    check(boxes.diff !== null && boxes.diff.height > 200, `Review's diff collapsed in the ${label}: ${JSON.stringify(boxes.diff)}`);
    check(boxes.header !== null && boxes.header.height > 0
        && boxes.header.top >= boxes.diff.top - 1 && boxes.header.bottom <= boxes.diff.bottom + 1,
        `Review's first diff header left the diff in the ${label}: ${JSON.stringify({ diff: boxes.diff, header: boxes.header })}`);
}

try {
    await new Promise((resolve, reject) => {
        provider.once("error", reject);
        provider.listen(0, "127.0.0.1", resolve);
    });
    configureFauxHome(trial.home, provider.address().port);
    const folder = join(trial.trialRoot, "work");
    mkdirSync(folder, { recursive: true });
    const app = await trial.launch();
    await app.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, folder);
    page = await app.firstWindow();
    await page.waitForSelector('.app[data-sessions="0"]', { timeout: 45_000 });
    await trial.waitForHost();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1500, 1000));
    await page.getByRole("button", { name: /No folder/ }).click();
    await page.getByRole("menuitem", { name: /Open folder/ }).click();
    await page.locator('.context-chips .chip-label:text-is("work")').waitFor();

    const input = page.locator(".composer-input:visible").first();
    const send = page.locator(".send-button:visible").first();
    await input.fill("BUILD NEST: create the nest file.");
    await input.press("Enter");
    await page.waitForSelector('[data-session][data-phase="attached"]', { timeout: 45_000 });
    await page.locator(".assistant-text", { hasText: BUILT }).last().waitFor({ timeout: 45_000 });
    await until("build turn settled", async () => await send.getAttribute("data-mode") === "send", 45_000);

    await page.locator(".diff-rollup .diff-review").click();
    const rightReview = page.locator('.live-content-layer [data-placement="rightPane"] [data-view="core.review"] .review-diffs');
    await rightReview.waitFor({ timeout: 15_000 });
    await page.waitForFunction(() => [...document.querySelectorAll(".review diffs-container")]
        .some((container) => container.shadowRoot?.querySelector("[data-line]") !== null), undefined, { timeout: 30_000 });
    await page.waitForTimeout(400);
    const rightBody = await reviewBody("rightPane", "right pane");

    const reviewTab = page.locator('[data-location="rightPane"] [data-container="core.review"][data-tab]');
    await reviewTab.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Move to center" }).click();
    const centerReview = page.locator('.live-content-layer [data-placement="center"] [data-view="core.review"] .review-diffs');
    await centerReview.waitFor({ timeout: 15_000 });
    await page.waitForTimeout(400);
    const centerBody = await reviewBody("center", "center");

    checkReviewBody(rightBody);
    checkReviewBody(centerBody);

    console.log("review body e2e passed");
} catch (error) {
    failed = true;
    console.error(error);
    if (page !== undefined) console.error("Page:", (await page.locator("body").innerText().catch(() => "unavailable")).slice(0, 5000));
} finally {
    try {
        await trial.cleanup();
    } finally {
        provider.closeAllConnections();
        if (provider.listening) await new Promise((resolve, reject) => provider.close((error) => error ? reject(error) : resolve()));
    }
}
if (failed) process.exitCode = 1;
