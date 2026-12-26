import { expect, test } from "bun:test";
import { createServer } from "node:http";

import { revokeStoredToken } from "../../src/plugins/revoke-sign-in.ts";

test("a revoke URL is called with the bearer token", async () => {
    let authorization: string | undefined;
    const server = createServer((request, response) => {
        authorization = request.headers.authorization;
        request.resume();
        request.on("end", () => {
            response.writeHead(200, { "content-type": "application/json" })
                .end("{}");
        });
    });
    await new Promise<void>((resolve) => {
        server.listen(0, "127.0.0.1", () => resolve());
    });
    const { port } = server.address() as { port: number };
    try {
        const revoked = await revokeStoredToken({
            accessToken: "abc",
            revokeUrl: `http://127.0.0.1:${port}/revoke`,
        });
        expect(revoked).toBe(true);
        expect(authorization).toBe("Bearer abc");
    } finally {
        server.closeAllConnections?.();
        server.close();
    }
});

test("without a revoke URL nothing is sent", async () => {
    let called = false;
    const revoked = await revokeStoredToken(
        { accessToken: "abc" },
        (async () => {
            called = true;
            return new Response(null, { status: 200 });
        }) as unknown as typeof fetch,
    );
    expect(revoked).toBe(false);
    expect(called).toBe(false);
});

test("a refused revoke reads as not revoked", async () => {
    const revoked = await revokeStoredToken(
        { accessToken: "abc", revokeUrl: "https://example.test/revoke" },
        (async () => new Response(null, { status: 500 })) as unknown as typeof fetch,
    );
    expect(revoked).toBe(false);
});

test("an unreachable revoke reads as not revoked", async () => {
    const revoked = await revokeStoredToken(
        { accessToken: "abc", revokeUrl: "https://example.test/revoke" },
        (async () => {
            throw new Error("offline");
        }) as unknown as typeof fetch,
    );
    expect(revoked).toBe(false);
});

const revocable = { accessToken: "abc", revokeUrl: "https://example.test/revoke" };

test("a 200 answer that says ok false reads as not revoked", async () => {
    const revoked = await revokeStoredToken(
        revocable,
        (async () => Response.json({ ok: false, error: "invalid_auth" })) as unknown as typeof fetch,
    );
    expect(revoked).toBe(false);
});

test("a revoke that never answers is given up on", async () => {
    const server = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        fetch: () => new Promise<Response>(() => {}),
    });
    try {
        const revoked = await revokeStoredToken(
            { accessToken: "abc", revokeUrl: `${server.url}revoke` },
            fetch,
            50,
        );
        expect(revoked).toBe(false);
    } finally {
        server.stop(true);
    }
}, 2_000);

test("the token is not sent to a plain http revoke URL", async () => {
    let called = false;
    const revoked = await revokeStoredToken(
        { accessToken: "abc", revokeUrl: "http://example.test/revoke" },
        (async () => {
            called = true;
            return new Response(null, { status: 200 });
        }) as unknown as typeof fetch,
    );
    expect(revoked).toBe(false);
    expect(called).toBe(false);
});
