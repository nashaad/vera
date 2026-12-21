import { tmpdir } from "node:os";
import { expect } from "bun:test";
import { createServer, type Server, type Socket } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { readPageServerUrlThroughHost } from "../../src/page-server/host-client.ts";
import { socketTest } from "../support/socket-probe.ts";

async function withServer(
    onSocket: (socket: Socket) => void,
    run: (socketPath: string) => Promise<void>,
): Promise<void> {
    const directory = mkdtempSync(join(tmpdir(), "vera-page-server-url-"));
    const socketPath = join(directory, "host.sock");
    const server: Server = createServer(onSocket);
    try {
        await new Promise<void>((resolve, reject) => {
            server.once("error", reject);
            server.listen(socketPath, resolve);
        });
        await run(socketPath);
    } finally {
        await new Promise<void>((resolve, reject) => {
            server.close((error) => error === undefined
                ? resolve()
                : reject(error));
        });
        rmSync(directory, { recursive: true, force: true });
    }
}

socketTest(
    "a completed page server reply close is not an unhandled rejection",
    async () => {
        const rejections: unknown[] = [];
        const onUnhandled = (reason: unknown): void => {
            rejections.push(reason);
        };
        process.on("unhandledRejection", onUnhandled);
        try {
            await withServer(
                (socket) => {
                    socket.setEncoding("utf8");
                    socket.on("data", () => {
                        socket.end(`${JSON.stringify({
                            type: "page_server_url",
                            url: "http://127.0.0.1:9/",
                        })}\n`);
                    });
                },
                async (socketPath) => {
                    const result = await readPageServerUrlThroughHost(socketPath);
                    expect(result).toEqual({ url: "http://127.0.0.1:9/" });
                    await new Promise((resolve) => setTimeout(resolve, 50));
                },
            );
            expect(rejections).toEqual([]);
        } finally {
            process.off("unhandledRejection", onUnhandled);
        }
    },
);

socketTest(
    "a Page server helper still fails when the host drops before the reply",
    async () => {
        await withServer(
            (socket) => {
                socket.resume();
                socket.end();
            },
            async (socketPath) => {
                await expect(readPageServerUrlThroughHost(socketPath))
                    .rejects.toThrow("host connection closed");
            },
        );
    },
);
