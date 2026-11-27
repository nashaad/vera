import { expect, test } from "bun:test";
import { gitProcessOptions } from "../../extensions/diff/model.ts";
import { stdioSpawnOptions } from "../../extensions/mcp/rpc.ts";

for (const platform of ["win32", "darwin", "linux"] as const) {
    test(`@core MCP stdio process options on ${platform}`, () => {
        expect(stdioSpawnOptions({ CROW: "caw" }, "/nest", platform)).toEqual({
            cwd: "/nest",
            env: { ...process.env, CROW: "caw" },
            stdio: ["pipe", "pipe", "ignore"],
            ...(platform === "win32" ? { windowsHide: true } : {}),
        });
    });

    test(`@core diff git process options on ${platform}`, () => {
        const signal = new AbortController().signal;
        expect(gitProcessOptions("/nest", signal, platform)).toEqual({
            cwd: "/nest",
            signal,
            encoding: "utf8",
            maxBuffer: 4 * 1024 * 1024,
            timeout: 10_000,
            ...(platform === "win32" ? { windowsHide: true } : {}),
        });
    });
}
