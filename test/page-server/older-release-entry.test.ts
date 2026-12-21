import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { writeOldEntryStandIn } from "../../src/page-server/older-releases.ts";

async function firstStdoutLine(child: ReturnType<typeof Bun.spawn>): Promise<string> {
    const reader = (child.stdout as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let buffered = "";
    while (!buffered.includes("\n")) {
        const { value, done } = await reader.read();
        if (done) break;
        buffered += decoder.decode(value, { stream: true });
    }
    reader.releaseLock();
    return buffered.split("\n")[0]?.trim() ?? "";
}

test("the old entry stand-in starts the page server and prints a loopback URL", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-old-entry-"));
    const home = join(root, "home");
    const assets = join(root, "assets");
    mkdirSync(home, { recursive: true });
    mkdirSync(assets, { recursive: true });
    writeFileSync(join(assets, "index.html"), "<html></html>\n");
    writeFileSync(join(assets, "main.js"), "console.log(1);\n");
    writeFileSync(join(assets, "styles.css"), "body{}\n");
    writeFileSync(join(assets, "build-id"), "stand-in\n");
    mkdirSync(join(root, "src"), { recursive: true });
    writeOldEntryStandIn(root);
    const repoPageServer = fileURLToPath(new URL("../../src/page-server", import.meta.url));
    symlinkSync(repoPageServer, join(root, "src", "page-server"));
    const child = Bun.spawn(
        ["bun", join(root, "src", "annex", "main.ts"), "--home", home, "--port", "0", "--assets", assets],
        { stdout: "pipe", stderr: "pipe" },
    );
    try {
        const line = await firstStdoutLine(child);
        expect(line.startsWith("http://127.0.0.1:")).toBe(true);
    } finally {
        child.kill("SIGTERM");
        await child.exited;
        rmSync(root, { recursive: true, force: true });
    }
});
