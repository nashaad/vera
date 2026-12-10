// Debug fixture: create a project and show where its record lands.
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "node:http";

import { until } from "../clients/desktop/test/faux-home.mjs";
import { startTrial } from "../clients/desktop/test/trial.mjs";
import { writeTrialConfig } from "./lib/measure.mjs";

const trial = startTrial();
writeTrialConfig(trial.home, 1);
const provider = createServer((request, response) => {
    request.resume();
    if (request.method === "GET" && request.url.endsWith("/models")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: [{ id: "crow-0" }] }));
        return;
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end("data: [DONE]\n\n");
});
function walk(path, depth = 0) {
    if (depth > 6) return;
    try {
        for (const entry of readdirSync(path, { withFileTypes: true })) {
            if (entry.name === "node_modules") continue;
            const child = join(path, entry.name);
            if (entry.isDirectory()) {
                console.log(`${"  ".repeat(depth)}${entry.name}/`);
                walk(child, depth + 1);
            } else {
                console.log(`${"  ".repeat(depth)}${entry.name} (${statSync(child).size})`);
            }
        }
    } catch (error) {
        console.log(`${"  ".repeat(depth)}[${error.code}]`);
    }
}
try {
    await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
    writeTrialConfig(trial.home, provider.address().port);
    console.log(`Trial ${trial.home}`);
    const app = await trial.launch();
    const page = await app.firstWindow();
    await page.waitForSelector('.app[data-sessions="0"]', { timeout: 60_000 });
    await trial.waitForHost();
    console.log(`projects enabled: ${await page.evaluate(() => window.veraDesktop?.projects !== undefined)}`);
    const created = await page.evaluate(async () => await window.veraDesktop.projects("create", { title: "Crow", ask: "Nest" }));
    console.log(`create: ${JSON.stringify(created)}`);
    if (created.ok) {
        const started = await page.evaluate(async (id) => await window.veraDesktop.startProjectCoordinator(id), created.value.id);
        console.log(`coordinator: ${JSON.stringify(started)}`);
        await until("some record", async () => {
            try { return readdirSync(join(trial.home, "extension-data", "projects", "projects")).length > 0; } catch { return false; }
        }, 10_000).catch(() => console.log("no record after 10 s"));
    }
    console.log("--- home ---");
    walk(trial.home);
    console.log("--- extension-data ---");
    walk(join(trial.home, "extension-data"));
} finally {
    await trial.cleanup().catch((error) => console.error(`cleanup: ${error.message}`));
    provider.close();
}
