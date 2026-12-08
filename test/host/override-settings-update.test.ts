import { expect } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startResidentHost } from "../../src/host/runtime.ts";
import { updateOverridesThroughHost } from "../../src/host/model-settings-client.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";
import { socketTest } from "../support/socket-probe.ts";

interface Row {
    readonly key: string;
    readonly value?: number | string;
    readonly source: string;
}

function contextLimitRow(settings: unknown): Row | undefined {
    const overrides = (settings as { overrides?: { rows: readonly Row[] } } | undefined)?.overrides;
    return overrides?.rows.find((row) => row.key === "contextLimit");
}

socketTest(
    "@core a sessionless override update writes and clears the global context limit",
    async () => {
        const root = await mkdtemp(join(tmpdir(), "vera-dev-ctxlimit-"));
        const home = join(root, "home");
        await mkdir(home, { recursive: true });
        const config = {
            schema_version: 1 as const,
            provider: "openrouter" as const,
            model: "faux/test",
            approval_mode: "auto" as const,
        };
        await writeFile(join(home, "config.json"), JSON.stringify(config));
        const previousHome = process.env.VERA_HOME;
        process.env.VERA_HOME = home;
        const socketPath = join(root, "host.sock");
        const host = await startResidentHost({
            home,
            config,
            createAdapter: () => new FauxAdapter([]),
            socketPath,
            lockPath: join(root, "host.json"),
            sessionDirectory: join(root, "sessions"),
        });
        const stored = async (): Promise<Record<string, unknown>> =>
            JSON.parse(await readFile(join(home, "config.json"), "utf8")) as Record<string, unknown>;
        try {
            const saved = await updateOverridesThroughHost(socketPath, { contextLimit: 65_536 });
            expect(contextLimitRow(saved)).toMatchObject({ value: 65_536, source: "configured" });
            expect((await stored()).context_limit).toBe(65_536);

            const cleared = await updateOverridesThroughHost(socketPath, { contextLimit: null });
            expect(contextLimitRow(cleared)?.source).toBe("default");
            expect("context_limit" in await stored()).toBe(false);

            await updateOverridesThroughHost(socketPath, { contextLimit: 131_072 });
            await updateOverridesThroughHost(socketPath, null);
            expect("context_limit" in await stored()).toBe(false);
        } finally {
            await host.close();
            process.env.VERA_HOME = previousHome ?? process.env.VERA_TEST_HOME!;
            await rm(root, { recursive: true, force: true });
        }
    },
);
