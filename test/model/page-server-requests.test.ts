import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { pageServerAddress, parseExtensionPages, readServedPages } from "../../clients/desktop/src/page-server-requests.ts";
import { pageServerBase } from "../../src/page-server/host-client.ts";
import { PAGE_SERVER_BUILT_IN_PAGES } from "../../src/page-server/built-in-pages.ts";
import { socketAndLoopbackTest } from "../support/socket-probe.ts";

const BUILT_IN_PATHS = PAGE_SERVER_BUILT_IN_PAGES.map((page) => page.href);

describe("the page server address the desktop window frames", () => {
    test("@core only plain http on a loopback host with a port is accepted", () => {
        expect(pageServerBase("http://127.0.0.1:8372")).toBe("http://127.0.0.1:8372/");
        expect(pageServerBase("http://localhost:9000/usage")).toBe("http://localhost:9000/");
        expect(pageServerBase("https://127.0.0.1:8372/")).toBeUndefined();
        expect(pageServerBase("http://127.0.0.1/")).toBeUndefined();
        expect(pageServerBase("http://example.com:8372/")).toBeUndefined();
        expect(pageServerBase("http://vera.localhost:8372/")).toBeUndefined();
        expect(pageServerBase("not a url")).toBeUndefined();
    });

    test("@core a page path stays on the page server", () => {
        const base = "http://127.0.0.1:8372/";
        expect(pageServerAddress(base, "/usage")).toBe("http://127.0.0.1:8372/usage");
        expect(pageServerAddress(base, "/x/budget/ledger?from=2026")).toBe("http://127.0.0.1:8372/x/budget/ledger?from=2026");
        expect(pageServerAddress(base, "//example.com/usage")).toBeUndefined();
        expect(pageServerAddress(base, "/\\example.com/usage")).toBeUndefined();
        expect(pageServerAddress(base, "usage")).toBeUndefined();
        expect(pageServerAddress(base, `/${"a".repeat(2_000)}`)).toBeUndefined();
        expect(pageServerAddress(base, 42)).toBeUndefined();
    });
});

describe("the extension page list", () => {
    test("@core each entry needs a label, an extension and a page path under /x/", () => {
        expect(parseExtensionPages([{ label: "Ledger", href: "/x/vera.budget/ledger", extensionId: "vera.budget", pageId: "ledger" }]))
            .toEqual([{ label: "Ledger", path: "/x/vera.budget/ledger", extensionId: "vera.budget", pageId: "ledger" }]);
        expect(parseExtensionPages([{ label: "Ledger", href: "/x/budget/ledger", extensionId: "vera.budget", pageId: "ledger" }])).toBeUndefined();
        expect(parseExtensionPages([{ label: "Ledger", href: "/x/vera.budget/other", extensionId: "vera.budget", pageId: "ledger" }])).toBeUndefined();
        expect(parseExtensionPages([{ label: "Ledger", href: "/usage", extensionId: "vera.budget" }])).toBeUndefined();
        expect(parseExtensionPages([{ label: "Ledger", href: "/x/budget/ledger/more", extensionId: "vera.budget" }])).toBeUndefined();
        expect(parseExtensionPages([{ label: "Ledger", href: "http://example.com/x/a/b", extensionId: "vera.budget" }])).toBeUndefined();
        expect(parseExtensionPages([{ href: "/x/budget/ledger", extensionId: "vera.budget" }])).toBeUndefined();
        expect(parseExtensionPages({ pages: [] })).toBeUndefined();
    });

    test("@core a page that asked for its own pane keeps the flag, and any other value for it is dropped", () => {
        const entry = { label: "Ledger", href: "/x/vera.budget/ledger", extensionId: "vera.budget", pageId: "ledger" };
        expect(parseExtensionPages([{ ...entry, pane: true }])).toEqual([{ label: "Ledger", path: "/x/vera.budget/ledger", extensionId: "vera.budget", pageId: "ledger", pane: true }]);
        expect(parseExtensionPages([{ ...entry, pane: "yes" }])).toEqual([{ label: "Ledger", path: "/x/vera.budget/ledger", extensionId: "vera.budget", pageId: "ledger" }]);
        expect(parseExtensionPages([{ ...entry, pane: false }])).toEqual([{ label: "Ledger", path: "/x/vera.budget/ledger", extensionId: "vera.budget", pageId: "ledger" }]);
    });

    test("long labels are cut and an oversized list is refused", () => {
        const [page] = parseExtensionPages([{ label: "L".repeat(500), href: "/x/a/b", extensionId: "a", pageId: "b" }]) ?? [];
        expect(page?.label.length).toBe(200);
        const many = Array.from({ length: 201 }, (_, index) => ({ label: `P${index}`, href: `/x/a/p${index}`, extensionId: "a" }));
        expect(parseExtensionPages(many)).toBeUndefined();
    });
});

async function withHost(pageServerUrl: string, run: (socketPath: string) => Promise<void>): Promise<void> {
    const directory = mkdtempSync(join(tmpdir(), "vera-page-server-pages-"));
    const socketPath = join(directory, "host.sock");
    const server: Server = createServer((socket: Socket) => {
        socket.setEncoding("utf8");
        socket.on("data", () => socket.end(`${JSON.stringify({ type: "page_server_url", url: pageServerUrl })}\n`));
    });
    try {
        await new Promise<void>((resolve, reject) => {
            server.once("error", reject);
            server.listen(socketPath, resolve);
        });
        await run(socketPath);
    } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        rmSync(directory, { recursive: true, force: true });
    }
}

socketAndLoopbackTest("@core the window lists the built-in pages and those the page server reports", async () => {
    const pageServer = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request) => new URL(request.url).pathname === "/api/pages"
            ? Response.json({ pages: [{ label: "Ledger", href: "/x/vera.budget/ledger", extensionId: "vera.budget", pageId: "ledger" }] })
            : new Response("missing", { status: 404 }),
    });
    try {
        await withHost(`http://127.0.0.1:${pageServer.port}`, async (socketPath) => {
            const result = await readServedPages(socketPath);
            if (!result.ok) throw new Error(result.reason);
            expect(result.url).toBe(`http://127.0.0.1:${pageServer.port}/`);
            expect(result.pages.map((page) => page.path)).toEqual([...BUILT_IN_PATHS, "/x/vera.budget/ledger"]);
            expect(result.extensionsFailure).toBeUndefined();
        });
    } finally {
        await pageServer.stop(true);
    }
});

socketAndLoopbackTest("a failed extension list still opens the built-in pages and says why", async () => {
    const pageServer = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("down", { status: 503 }) });
    try {
        await withHost(`http://127.0.0.1:${pageServer.port}/`, async (socketPath) => {
            const result = await readServedPages(socketPath);
            if (!result.ok) throw new Error(result.reason);
            expect(result.pages.map((page) => page.path)).toEqual(BUILT_IN_PATHS);
            expect(result.extensionsFailure).toBe("The page list request failed with status 503.");
        });
    } finally {
        await pageServer.stop(true);
    }
});

socketAndLoopbackTest("@core a page server the host names off the loopback host is refused", async () => {
    await withHost("http://example.com:8372/", async (socketPath) => {
        const result = await readServedPages(socketPath);
        expect(result).toEqual({ ok: false, reason: "The host gave a page address this window does not open: http://example.com:8372/" });
    });
});

test("no host socket means no pages", async () => {
    expect(await readServedPages(undefined)).toEqual({ ok: false, reason: "The host is not running." });
});
