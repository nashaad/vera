import { expect } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startAnnexProcess } from "../../src/host/annex-process.ts";
import { defaultHostLogPath } from "../../src/host/host-log.ts";
import { socketAndLoopbackTest } from "../support/socket-probe.ts";

socketAndLoopbackTest("@core checkout annex launches and serves its selected assets", async () => {
    const home = await mkdtemp(join(tmpdir(), "vera-annex-checkout-"));
    let annex: Awaited<ReturnType<typeof startAnnexProcess>> | undefined;
    try {
        const assets = join(home, "assets");
        await mkdir(assets);
        await writeFile(join(assets, "index.html"), "<html>annex fixture</html>");
        await writeFile(join(assets, "main.js"), "");
        await writeFile(join(assets, "styles.css"), "");
        annex = await startAnnexProcess({ home, assets, defaultHome: join(home, "other") });
        const response = await fetch(new URL("/usage", annex.url));
        expect(response.status).toBe(200);
        expect(await response.text()).toContain("annex fixture");
        if (process.platform === "win32") {
            const entries = (await readFile(defaultHostLogPath(home), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
            expect(entries.filter((entry) => entry.type === "release_bun_fallback" && entry.level === "warn" && entry.message.includes("annex"))).toHaveLength(1);
        }
    } finally {
        await annex?.close();
        await rm(home, { recursive: true, force: true });
    }
}, 15_000);
