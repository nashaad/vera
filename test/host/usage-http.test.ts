import { afterAll, expect, test } from "bun:test";
import {
    chmodSync,
    existsSync,
    mkdtempSync,
    renameSync,
    rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import type { HostLogEntry } from "../../src/host/host-log.ts";

import { packWebAssets } from "../../scripts/pack-web.ts";
import { packedPageServerRoot } from "../../src/release/layout.ts";
import { startPageServer } from "../../src/page-server/server.ts";
import {
    foldUsageReport,
    type UsageReport,
} from "../../src/page-server/usage-report.ts";
import { readPageServerUrlThroughHost } from "../../src/page-server/host-client.ts";
import { startResidentHost } from "../../src/host/runtime.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";
import { writeProviderCatalogSnapshot } from "../../src/model/catalog-cache.ts";
import type { ModelMessage, ModelUsage } from "../../src/model/types.ts";
import { SessionStore } from "../../src/store/session-store.ts";

const temporaryDirectories: string[] = [];
const servers: { close(): Promise<void> }[] = [];

afterAll(async () => {
    await Promise.all(servers.splice(0).map((server) => server.close()));
    for (const directory of temporaryDirectories) {
        rmSync(directory, { recursive: true, force: true });
    }
});

const NOW = new Date(2026, 7, 29, 15, 0, 0);

function tempDir(prefix: string): string {
    const directory = mkdtempSync(join(tmpdir(), prefix));
    temporaryDirectories.push(directory);
    return directory;
}

function usage(overrides: Partial<ModelUsage> = {}): ModelUsage {
    return {
        inputTokens: 1_000,
        outputTokens: 100,
        cachedInputTokens: 0,
        reasoningTokens: 0,
        totalTokens: 1_100,
        cost: 0.41,
        ...overrides,
    };
}

async function packedWebDir(): Promise<string> {
    const directory = tempDir("vera-packed-web-");
    await packWebAssets(directory, { force: true });
    return directory;
}

async function writeSession(directory: string): Promise<void> {
    const path = join(directory, "live.jsonl");
    const store = await SessionStore.create(path, {
        sessionId: "live",
        cwd: "/work/vera",
        now: () => NOW,
    });
    await store.appendMessage({
        role: "user",
        content: [{ type: "text", text: "hello" }],
    });
    const message: ModelMessage = {
        role: "assistant",
        content: [{ type: "text", text: "ok" }],
        source: {
            provider: "openrouter",
            api: "openrouter",
            model: "anthropic/claude-sonnet-4",
        },
        usage: usage(),
        durationMs: 500,
        stopReason: "stop",
    };
    await store.appendMessage(message);
}

test("GET /api/usage?window=7d returns a folded report on loopback", async () => {
    const sessionDirectory = tempDir("vera-usage-http-");
    const cacheDir = tempDir("vera-usage-http-cache-");
    writeProviderCatalogSnapshot({
        schema_version: 2,
        provider: "openrouter",
        fetched_at: NOW.toISOString(),
        models: [{
            id: "anthropic/claude-sonnet-4",
            label: "Claude Sonnet 4",
            levels: [{ id: "medium", label: "Medium" }],
            pricing: { input: 3, output: 15 },
        }],
    }, { cacheDir });
    await writeSession(sessionDirectory);
    const server = await startPageServer({
        sessionDirectory,
        catalogCacheDir: cacheDir,
        webRoot: await packedWebDir(),
        fold: (window) => foldUsageReport({
            sessionDirectory,
            window,
            now: NOW,
            catalogCacheDir: cacheDir,
        }),
    });
    servers.push(server);
    expect(server.url.startsWith("http://127.0.0.1:")).toBe(true);

    const root = await fetch(server.url);
    expect(root.status).toBe(404);

    const bad = await fetch(`${server.url}api/usage?window=year`);
    expect(bad.status).toBe(400);

    const response = await fetch(`${server.url}api/usage?window=7d`);
    expect(response.status).toBe(200);
    const report = await response.json() as UsageReport;
    expect(report.window.id).toBe("7d");
    expect(report.totals.spend.reported).toBeCloseTo(0.41, 8);
    expect(report.totals.calls).toBe(1);
    expect(report.sessions[0]).toMatchObject({
        inputTokens: 1_000,
        outputTokens: 100,
        totalTokens: 1_100,
    });

    const page = await fetch(`${server.url}usage`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("<title>Vera</title>");

    const script = await fetch(`${server.url}main.js`);
    expect(script.status).toBe(200);
    const javascript = await script.text();
    expect(javascript).toContain("at current OpenRouter rates");
    expect(javascript).toContain("/api/usage");
    expect(javascript).toContain("/api/usage/session/");
    expect(javascript).toContain("aria-label");
    expect(javascript).toContain("Menu");
    expect(javascript).toContain("≡");
    expect(javascript).toContain("combobox");
    expect(javascript).toContain("nav-sidebar");
    expect(javascript).toContain("Close menu");
    expect(javascript).toContain("Tokens");
    expect(javascript).not.toContain("this machine · this profile");
    expect(javascript).not.toContain("this machine · loopback");

    const missing = await fetch(`${server.url}api/usage/session/nope?window=7d`);
    expect(missing.status).toBe(404);

    const detail = await fetch(`${server.url}api/usage/session/live?window=all`);
    expect(detail.status).toBe(200);
    const body = await detail.json() as { session: { id: string }; calls: unknown[] };
    expect(body.session.id).toBe("live");
    expect(body.calls).toHaveLength(1);

});

test("GET /api/usage/lifetime reads exact counters for one session", async () => {
    const sessionDirectory = tempDir("vera-usage-lifetime-http-");
    await writeSession(sessionDirectory);
    const server = await startPageServer({ sessionDirectory });
    servers.push(server);

    const lifetime = await fetch(`${server.url}api/usage/lifetime?session=live`);
    expect(lifetime.status).toBe(200);
    expect(lifetime.headers.get("cache-control")).toBe("no-store");
    expect(await lifetime.json()).toEqual({
        inputTokens: 1_000,
        outputTokens: 100,
        calls: 1,
        compactions: 0,
    });
    const withChildren = await fetch(
        `${server.url}api/usage/lifetime?session=live&subagents=1`,
    );
    expect(await withChildren.json()).toEqual({
        inputTokens: 1_000,
        outputTokens: 100,
        calls: 1,
        compactions: 0,
    });
    const missingLifetime = await fetch(
        `${server.url}api/usage/lifetime?session=nope`,
    );
    expect(missingLifetime.status).toBe(404);
    const invalidLifetime = await fetch(
        `${server.url}api/usage/lifetime?session=..%2F..%2Fetc`,
    );
    expect(invalidLifetime.status).toBe(400);
});

test("missing packed assets fail with an explicit path", async () => {
    const sessionDirectory = tempDir("vera-usage-http-missing-");
    await expect(startPageServer({
        sessionDirectory,
        webRoot: tempDir("vera-usage-http-empty-"),
    })).rejects.toThrow(/Packed page server asset missing: .*index\.html/);
});

test("usage server defaults to the packed release page server root", async () => {
    await packWebAssets(packedPageServerRoot(), { force: true });
    const server = await startPageServer({
        sessionDirectory: tempDir("vera-usage-http-default-"),
    });
    servers.push(server);
    const page = await fetch(`${server.url}usage`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("<title>Vera</title>");
});

test("resident host answers page_server_url with a loopback base URL", async () => {
    const root = tempDir("vera-usage-runtime-");
    const host = await startResidentHost({
        config: {
            schema_version: 1,
            provider: "openrouter",
            model: "faux/test",
            approval_mode: "auto",
        },
        createAdapter: () => new FauxAdapter([]),
        socketPath: join(root, "host.sock"),
        lockPath: join(root, "host.json"),
        sessionDirectory: join(root, "sessions"),
        eventLogDirectory: join(root, "logs"),
        webRoot: await packedWebDir(),
    });
    try {
        const result = await readPageServerUrlThroughHost(host.server.socketPath);
        if (!("url" in result) || typeof result.url !== "string") {
            throw new Error(`expected page server url, got ${JSON.stringify(result)}`);
        }
        expect(result.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
        expect(result.url.endsWith("/usage")).toBe(false);
        const page = await fetch(new URL("usage", result.url).href);
        expect(page.status).toBe(200);
        expect(await page.text()).toContain("<title>Vera</title>");
        expect(host.health.page_server).toBe("ok");
        expect(host.pageServerPid).toBeGreaterThan(0);
    } finally {
        await host.close();
    }
});

test("unreadable packed assets fail with an explicit path", async () => {
    const webRoot = await packedWebDir();
    chmodSync(join(webRoot, "index.html"), 0);
    try {
        await expect(startPageServer({
            sessionDirectory: tempDir("vera-usage-http-unreadable-"),
            webRoot,
        })).rejects.toThrow(/Packed page server asset (missing|unreadable): .*index\.html/);
    } finally {
        chmodSync(join(webRoot, "index.html"), 0o600);
    }
});

test("missing packed assets report page server: failed in host health", async () => {
    const root = tempDir("vera-usage-health-");
    const entries: HostLogEntry[] = [];
    const host = await startResidentHost({
        config: {
            schema_version: 1,
            provider: "openrouter",
            model: "faux/test",
            approval_mode: "auto",
        },
        createAdapter: () => new FauxAdapter([]),
        socketPath: join(root, "host.sock"),
        lockPath: join(root, "host.json"),
        sessionDirectory: join(root, "sessions"),
        eventLogDirectory: join(root, "logs"),
        webRoot: tempDir("vera-usage-health-empty-"),
        startupLog: (entry) => entries.push(entry),
    });
    try {
        expect(host.health.page_server).toBe("failed");
        expect(host.health.pageServerReason).toMatch(/Packed page server asset missing:/);
        const failed = entries.find((entry) => entry.type === "page_server_failed");
        expect(failed).toMatchObject({
            type: "page_server_failed",
            health: "page server: failed",
        });
        expect(String(failed?.message)).toMatch(/Packed page server asset missing:/);
        const result = await readPageServerUrlThroughHost(host.server.socketPath);
        if (!("unavailable" in result) || typeof result.unavailable !== "string") {
            throw new Error(`expected page server unavailable, got ${JSON.stringify(result)}`);
        }
        expect(result.unavailable).toMatch(/Packed page server asset missing:/);
        expect(result.unavailable).toContain("Restart the host to open Usage and other pages again.");
    } finally {
        await host.close();
    }
});

test("packed host serves usage with clients/page-server and react hidden", async () => {
    const webRoot = await packedWebDir();
    const hostRoot = tempDir("vera-usage-hidden-");
    const repoRoot = resolve(import.meta.dir, "../..");
    const sourceWeb = join(repoRoot, "clients", "page-server");
    const react = join(repoRoot, "node_modules", "react");
    const hiddenWeb = `${sourceWeb}.hidden-${process.pid}`;
    const hiddenReact = `${react}.hidden-${process.pid}`;
    if (!existsSync(sourceWeb)) {
        throw new Error(`clients/page-server is missing at ${sourceWeb}`);
    }
    if (!existsSync(react)) {
        throw new Error(
            "node_modules/react is missing, run bun install in this worktree",
        );
    }
    try {
        renameSync(sourceWeb, hiddenWeb);
        renameSync(react, hiddenReact);
        const serve = resolve(import.meta.dir, "usage-packed-serve.ts");
        const ran = Bun.spawnSync(["bun", serve, webRoot, hostRoot], {
            stdout: "pipe",
            stderr: "pipe",
            env: { ...process.env },
        });
        if (ran.exitCode !== 0) {
            throw new Error(ran.stderr.toString() || `exit ${ran.exitCode}`);
        }
        expect(ran.exitCode).toBe(0);
        expect(ran.stdout.toString()).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/\n$/);
    } finally {
        if (existsSync(hiddenWeb) && !existsSync(sourceWeb)) {
            renameSync(hiddenWeb, sourceWeb);
        }
        if (existsSync(hiddenReact) && !existsSync(react)) {
            renameSync(hiddenReact, react);
        }
    }
});
