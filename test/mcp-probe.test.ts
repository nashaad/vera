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

test("a probe refuses non-HTTPS remote hosts and never sends the token", async () => {
    let hits = 0;
    const server = createServer((request, response) => {
        hits += 1;
        request.resume();
        response.writeHead(200).end("{}");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as { port: number }).port;
    try {
        expect(await probeMcpServer({
            url: `http://localhost:${port}/mcp`,
            accessToken: "good",
        })).toBe("unreachable");
        expect(await probeMcpServer({
            url: `http://127.evil.test:${port}/mcp`,
            accessToken: "good",
            timeoutMs: 500,
        })).toBe("unreachable");
        expect(hits).toBe(0);
    } finally {
        server.closeAllConnections?.();
        server.close();
    }
});

test("a redirect does not forward the stored token", async () => {
    let targetHits = 0;
    const target = createServer((request, response) => {
        targetHits += 1;
        request.resume();
        response.writeHead(200).end("{}");
    });
    const targetPort = await new Promise<number>((resolve) => {
        target.listen(0, "127.0.0.1", () =>
            resolve((target.address() as { port: number }).port));
    });
    const redirect = createServer((request, response) => {
        request.resume();
        response.writeHead(302, {
            location: `http://127.0.0.1:${targetPort}/mcp`,
        }).end();
    });
    const redirectPort = await new Promise<number>((resolve) => {
        redirect.listen(0, "127.0.0.1", () =>
            resolve((redirect.address() as { port: number }).port));
    });
    try {
        expect(await probeMcpServer({
            url: `http://127.0.0.1:${redirectPort}/mcp`,
            accessToken: "good",
        })).toBe("unreachable");
        expect(targetHits).toBe(0);
    } finally {
        redirect.closeAllConnections?.();
        redirect.close();
        target.closeAllConnections?.();
        target.close();
    }
});
