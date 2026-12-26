import { afterEach, expect, test } from "bun:test";

import { runMcpLoginTask } from "../clients/desktop/src/mcp-login/run-task.ts";
import {
    parseMcpLoginTask,
    parseMcpLoginTaskReply,
} from "../clients/desktop/src/mcp-login/task-protocol.ts";
import { mcpTokenStoreDirectory, TokenStore } from "../extensions/mcp/tokens.ts";
import { temporaryDirectory } from "./extensions/fixtures/mcp-token-directory.ts";

const previousHome = process.env.VERA_HOME;
afterEach(() => {
    process.env.VERA_HOME = previousHome;
});

test("the sign-out task deletes the token and then revokes it", async () => {
    const home = temporaryDirectory();
    process.env.VERA_HOME = home;
    const store = new TokenStore(mcpTokenStoreDirectory(home));
    const atRevoke: unknown[] = [];
    const server = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        fetch: () => {
            atRevoke.push(store.read("fx"));
            return Response.json({ ok: true });
        },
    });
    try {
        store.write("fx", {
            accessToken: "abc",
            tokenEndpoint: "https://example.test/token",
            clientId: "client",
            resource: "https://example.test/mcp",
            revokeUrl: `${server.url}revoke`,
        });
        const task = parseMcpLoginTask(structuredClone({ kind: "sign-out", server: "fx" }))!;
        const reply = await runMcpLoginTask(task);

        expect(parseMcpLoginTaskReply(structuredClone(reply))).toEqual({ ok: true, revoked: true });
        expect(atRevoke).toEqual([undefined]);
        expect(await runMcpLoginTask(task))
            .toEqual({ ok: false, reason: "No saved sign-in for fx." });
    } finally {
        server.stop(true);
    }
});
