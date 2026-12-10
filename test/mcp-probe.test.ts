import { expect, test } from "bun:test";
import { createServer } from "node:http";

import { probeMcpServer } from "../clients/desktop/src/mcp-login/probe.ts";

function serve(
    status: (authorization: string | undefined) => number,
): Promise<{ url: string; port: number; close: () => void }> {
    const server = createServer((request, response) => {
        request.resume();
        request.on("end", () => {
            response
                .writeHead(status(request.headers.authorization))
                .end("{}");
        });
    });
    return new Promise((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            const { port } = server.address() as { port: number };
            resolve({
                url: `http://127.0.0.1:${port}/mcp`,
                port,
                close: () => {
                    server.closeAllConnections?.();
                    server.close();
                },
            });
        });
    });
}

test("a reachable server accepts the stored token", async () => {
    const fixture = await serve((authorization) =>
        authorization === "Bearer good" ? 200 : 401);
    try {
        expect(await probeMcpServer({
            url: fixture.url,
            accessToken: "good",
        })).toBe("ok");
    } finally {
        fixture.close();
    }
});

test("a rejected token reads as expired", async () => {
    const fixture = await serve((authorization) =>
        authorization === "Bearer good" ? 200 : 401);
    try {
        expect(await probeMcpServer({
            url: fixture.url,
            accessToken: "stale",
        })).toBe("expired");
    } finally {
        fixture.close();
    }
});

test("a server that cannot be reached reads as unreachable", async () => {
    const fixture = await serve(() => 200);
    const { url } = fixture;
    fixture.close();
    expect(await probeMcpServer({
        url,
        accessToken: "good",
        timeoutMs: 1_000,
    })).toBe("unreachable");
});
