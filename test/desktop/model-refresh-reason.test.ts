import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { refreshProvider } from "../../clients/desktop/src/model-requests.ts";
import {
    refreshCatalogs,
    refreshFailureNotice,
    type CatalogRefreshResult,
} from "../../clients/ui/src/models/catalog-refresh.ts";
import type { ProviderStatus } from "../../clients/ui/src/protocol/bridge.ts";

const REASON = "Catalog request returned HTTP 401: invalid x-api-key.";

test("a refused provider refresh reaches the settings notice with its reason", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-refresh-notice-"));
    const socketPath = join(root, "host.sock");
    const server = createServer((socket) => {
        let buffered = "";
        socket.on("data", (chunk) => {
            buffered += chunk.toString("utf8");
            if (!buffered.includes("\n")) return;
            const request = JSON.parse(buffered.split("\n")[0]!) as { provider: string };
            socket.end(`${JSON.stringify({ type: "catalog_refresh_failed", provider: request.provider, reason: REASON })}\n`);
        });
    });
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    try {
        const bridge = {
            refreshCatalog: (provider: string, workspace?: string) => refreshProvider(socketPath, provider, workspace),
        };
        const provider = { id: "anthropic", name: "Anthropic", enabled: true } as ProviderStatus;
        const result: CatalogRefreshResult = await refreshCatalogs(
            bridge,
            [provider],
            undefined,
            async () => {},
            () => {},
        );
        expect(result.succeeded).toBe(0);
        expect(refreshFailureNotice(result.succeeded, result.failures))
            .toBe(`Refresh failed. Anthropic: ${REASON}`);
    } finally {
        server.close();
        await rm(root, { recursive: true, force: true });
    }
});
