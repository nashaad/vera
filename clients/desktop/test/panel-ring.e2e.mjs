// Project panel ring and chat inset test for the desktop shell. Run with: node clients/desktop/test/panel-ring.e2e.mjs
// The working state's ring animates through the shared session-spin keyframes, and the chat's
// transcript and composer set their text down at the same 16px side inset.

import { createServer } from "node:http";

import { configureFauxHome, streamChunk } from "./faux-home.mjs";
import { startTrial } from "./trial.mjs";

const LONG_TIMEOUT = 45_000;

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
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(streamChunk(body.model, { role: "assistant", content: "Insets check." }, "stop"));
        response.end("data: [DONE]\n\n");
    });
});

const THEME = {
    "--vera-space": "4px",
    "--vera-font-ui": "-apple-system, BlinkMacSystemFont, \"Segoe UI\", Inter, system-ui, sans-serif",
    "--vera-font-size": "13px",
    "--vera-font-size-label": "12px",
    "--vera-font-size-body": "14.5px",
    "--vera-surface-panel": "#1b1b1b",
    "--vera-surface-hover": "#1e1e1e",
    "--vera-text": "#e6e6e6",
    "--vera-text-muted": "#b4b4b4",
    "--vera-border-input": "#343434",
    "--vera-accent": "#e8582a",
    "--vera-warning": "#d9a441",
    "--vera-success": "#6da678",
    "--vera-motion": "120ms ease",
    "--vera-motion-loop": "1600ms linear",
};

const SNAPSHOT = {
    version: 1,
    project: { id: "ring-project", title: "Ring project", coordinatorId: "ring-coordinator" },
    panel: "threads",
    theme: { attributes: { "data-theme": "dark", "data-reduce-motion": "false", "color-scheme": "dark" }, variables: THEME },
    threads: [{
        id: "working",
        title: "Working",
        threads: [{ id: "ring-thread", name: "Ring thread", summary: "A thread", group: "working", unread: false, resolved: false }],
    }, {
        id: "review",
        title: "Review",
        threads: [{ id: "review-thread", name: "Review thread", summary: "A thread", group: "review", unread: false, resolved: false }],
    }],
    context: {
        description: { saving: false, saveToken: 0 },
        folders: { status: "ready", folders: [], busy: false },
        artifacts: { available: true, rows: [] },
        roots: { rows: [], loading: false },
        files: { rows: [], page: 1, hasPreviousPage: false, hasNextPage: false, truncated: false, loading: false },
    },
};

const trial = startTrial();
let failed = false;
let page;

try {
    await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
    configureFauxHome(trial.home, provider.address().port);
    const app = await trial.launch();
    page = await app.firstWindow();
    await page.waitForSelector(".app[data-sessions=\"0\"]", { timeout: LONG_TIMEOUT });

    await app.evaluate(async ({ BrowserWindow, ipcMain, session }, { snapshot, page, preload, partition }) => {
        const view = new BrowserWindow({
            width: 420,
            height: 420,
            show: false,
            webPreferences: {
                session: session.fromPartition(partition),
                preload,
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: true,
            },
        });
        const ready = new Promise((resolve) => ipcMain.once("vera:project-panel-ready", resolve));
        await view.loadFile(page);
        await ready;
        view.webContents.send("vera:project-panel-snapshot", snapshot);
        globalThis.ringPanel = view;
    }, {
        snapshot: SNAPSHOT,
        page: new URL("../dist/panel/panel.html", import.meta.url).pathname,
        preload: new URL("../dist/project-panel-preload.cjs", import.meta.url).pathname,
        partition: "vera-project-panel",
    });
    const panelPage = app.windows().find((candidate) => candidate.url().endsWith("/panel.html"));
    if (panelPage === undefined) throw new Error("The panel window did not open.");
    await panelPage.waitForSelector(".thread-state[data-state=\"working\"]", { timeout: LONG_TIMEOUT });
    const animation = await panelPage.locator(".thread-state[data-state=\"working\"]").evaluate((node) => getComputedStyle(node).animationName);
    if (animation !== "session-spin") throw new Error(`The working ring's animation is ${animation}.`);

    // The review mark is an icon of the ring's own weight, centred in the circle rather than a text glyph.
    const review = await panelPage.locator(".thread-state[data-state=\"review\"]").evaluate((node) => {
        const icon = node.querySelector("svg");
        if (icon === null) return null;
        const ring = node.getBoundingClientRect();
        const box = icon.getBoundingClientRect();
        const style = getComputedStyle(icon);
        return {
            width: style.width,
            strokeWidth: style.strokeWidth,
            offsetX: box.left + box.width / 2 - (ring.left + ring.width / 2),
            offsetY: box.top + box.height / 2 - (ring.top + ring.height / 2),
        };
    });
    console.log("Review icon:", JSON.stringify(review));
    if (review === null) throw new Error("The review ring has no icon.");
    if (review.width !== "11px" || review.strokeWidth !== "1.9px") {
        throw new Error(`The review icon is ${review.width} at stroke ${review.strokeWidth}.`);
    }
    if (Math.abs(review.offsetX) > 0.5 || Math.abs(review.offsetY) > 0.5) {
        throw new Error(`The review icon is off centre by ${JSON.stringify({ x: review.offsetX, y: review.offsetY })}.`);
    }

    // A turn puts a transcript beside the composer.
    const input = page.locator(".composer-input").first();
    await input.fill("Check the insets");
    await input.press("Enter");
    await page.waitForSelector(".transcript-scroll[data-session]", { timeout: LONG_TIMEOUT });

    // The transcript sets its text down inside the scrollbar gutter; the composer pads directly.
    // Pane placement is the case that used to tighten both to half the inset.
    const insets = await page.evaluate(() => {
        const scroller = document.querySelector(".transcript-scroll");
        const transcript = scroller?.querySelector(".transcript");
        const composer = document.querySelector(".composer-wrap");
        if (!scroller || !transcript || !composer) return null;
        const body = document.body;
        const placement = body.getAttribute("data-placement");
        body.setAttribute("data-placement", "rightPane");
        try {
            const transcriptStyle = getComputedStyle(transcript);
            const composerStyle = getComputedStyle(composer);
            const gutter = (scroller.offsetWidth - scroller.clientWidth) / 2;
            return {
                gutter,
                transcript: { left: parseFloat(transcriptStyle.paddingLeft) + gutter, right: parseFloat(transcriptStyle.paddingRight) + gutter },
                composer: { left: parseFloat(composerStyle.paddingLeft), right: parseFloat(composerStyle.paddingRight) },
            };
        } finally {
            if (placement === null) body.removeAttribute("data-placement");
            else body.setAttribute("data-placement", placement);
        }
    });
    console.log("Insets:", JSON.stringify(insets));
    if (insets === null) throw new Error("No transcript and composer in the window.");
    for (const [name, sides] of Object.entries({ transcript: insets.transcript, composer: insets.composer })) {
        if (Math.abs(sides.left - 16) > 0.5 || Math.abs(sides.right - 16) > 0.5) {
            throw new Error(`The ${name} insets are ${JSON.stringify(sides)}, not 16px on both sides.`);
        }
    }

    console.log("panel ring e2e passed");
} catch (error) {
    failed = true;
    console.error(error);
    if (page !== undefined) console.error("Page text:", await page.locator(".app").first().innerText().catch(() => "unreadable"));
} finally {
    await trial.cleanup();
    provider.closeAllConnections();
    await new Promise((resolve) => provider.close(resolve));
}
process.exit(failed ? 1 : 0);
