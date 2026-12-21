import { expect } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startPageServerProcess } from "../../src/host/page-server-process.ts";
import { defaultHostLogPath } from "../../src/host/host-log.ts";
import { socketAndLoopbackTest } from "../support/socket-probe.ts";

socketAndLoopbackTest("@core checkout page server launches and serves its selected assets", async () => {
    const home = await mkdtemp(join(tmpdir(), "vera-page-server-checkout-"));
    let pageServer: Awaited<ReturnType<typeof startPageServerProcess>> | undefined;
    try {
        const assets = join(home, "assets");
        await mkdir(assets);
        await writeFile(join(assets, "index.html"), "<html>page server fixture</html>");
        await writeFile(join(assets, "main.js"), "");
        await writeFile(join(assets, "styles.css"), "");
        pageServer = await startPageServerProcess({ home, assets, defaultHome: join(home, "other") });
        const response = await fetch(new URL("/usage", pageServer.url));
        expect(response.status).toBe(200);
        expect(await response.text()).toContain("page server fixture");
        if (process.platform === "win32") {
            const entries = (await readFile(defaultHostLogPath(home), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
            expect(entries.filter((entry) => entry.type === "release_bun_fallback" && entry.level === "warn" && entry.message.includes("pageServer"))).toHaveLength(1);
        }
    } finally {
        await pageServer?.close();
        await rm(home, { recursive: true, force: true });
    }
}, 15_000);
