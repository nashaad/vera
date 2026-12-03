import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startStdioTransport } from "../extensions/mcp/rpc.ts";

test.skipIf(process.platform !== "win32")("MCP talks to a named cmd server", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vera-mcp-cmd-"));
    const script = join(dir, "server.cmd");
    writeFileSync(script, '@echo off\r\n"%~1" "%~dp0server.js"\r\n');
    writeFileSync(join(dir, "server.js"), `
process.stdin.once("data", (data) => {
    const request = JSON.parse(data.toString());
    console.log(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { pid: process.pid } }));
    setTimeout(() => process.exit(0), 1500);
});
`);
    try {
        const transport = startStdioTransport([script, process.execPath], {}, dir);
        const result = await transport.request("test", {}) as { pid: number };
        expect(result.pid).toBeGreaterThan(0);
        await transport.close();
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}, 10000);
