import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createServer } from "node:http";

import { configureFauxHome } from "./faux-home.mjs";
import { startTrial } from "./trial.mjs";

const provider = createServer((request, response) => {
    request.resume();
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ data: [{ id: "crow-0" }] }));
});
const trial = startTrial();
let app;
let hostPid;

function exited(pid) {
    try {
        process.kill(pid, 0);
        return false;
    } catch (error) {
        if (error.code === "ESRCH") return true;
        throw error;
    }
}

try {
    await new Promise((resolve, reject) => {
        provider.once("error", reject);
        provider.listen(0, "127.0.0.1", resolve);
    });
    configureFauxHome(trial.home, provider.address().port);
    app = await trial.launch();
    const page = await app.firstWindow();
    await page.waitForSelector('.app[data-sessions="0"]', { timeout: 45_000 });
    hostPid = await trial.waitForHost();
    await page.locator('[data-extension-page="/x/vera.notes/notes"]').click({ timeout: 45_000 });
    const notes = page.frameLocator("iframe.browser-frame");
    await notes.locator(".notes-search-open").click({ timeout: 45_000 });
    const search = page.locator("[data-search]");
    await search.waitFor({ timeout: 10_000 });
    const tab = await page.locator('[role="tab"][aria-selected="true"]').getAttribute("data-kind");
    if (tab !== "notes") throw new Error(`The Notes search button opened the ${tab} tab.`);
    console.log("the Notes page's search button opens Cmd+K on the Notes tab");
} finally {
    const electronPid = app?.process().pid;
    provider.close();
    await trial.cleanup();
    for (const pid of [electronPid, hostPid]) {
        if (pid === undefined) continue;
        for (let attempt = 0; attempt < 100 && !exited(pid); attempt += 1) {
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        assert(exited(pid), `Trial process ${pid} is still running`);
    }
    assert(!existsSync(trial.trialRoot), "Trial home was not removed");
}
