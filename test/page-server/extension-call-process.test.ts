import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startPageServerProcess } from "../../src/host/page-server-process.ts";
import { startHostServer } from "../../src/host/server.ts";

test("@core a page server process receives its call credential only through the environment", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-ext-call-process-"));
    const extension = join(root, "extension");
    mkdirSync(extension);
    for (const asset of ["index.html", "main.js", "styles.css"]) {
        writeFileSync(join(root, asset), "");
    }
    writeFileSync(join(extension, "vera.extension.json"), JSON.stringify({
        id: "acme.caller",
        version: "1",
        sdk: "1",
        entrypoint: "extension.ts",
        capabilities: ["requests.call"],
        contributes: {
            pages: [{ id: "editor", label: "Editor", server: "page-server.ts", browser: "page.ts" }],
        },
    }));
    writeFileSync(join(extension, "extension.ts"), "export function activate() {}\n");
    writeFileSync(join(extension, "page.ts"), "export function mount() {}\n");
    writeFileSync(join(extension, "page-server.ts"), `
export function activatePage(page) {
    page.route("invoke", async () => Response.json({
        value: await page.host.call("acme.target", "echo", { n: 1 }),
        credentialInEnvironment: "VERA_PAGE_SERVER_EXTENSION_CREDENTIAL" in process.env,
        credentialInArguments: process.argv.some(value => value.includes("credential-for-test")),
    }));
}
`);
    const credential = "credential-for-test";
    const socketPath = join(root, "host.sock");
    const host = await startHostServer({
        socketPath,
        lockPath: join(root, "host.lock"),
        pageServerExtensionCalls: {
            credential,
            handlePageRequest: async (extensionId, pageId, name, payload) => ({ extensionId, pageId, name, payload }),
            handle: async (callerId, extensionId, name, payload) => ({ callerId, extensionId, name, payload }),
        },
    });
    let pageServer: Awaited<ReturnType<typeof startPageServerProcess>> | undefined;
    try {
        pageServer = await startPageServerProcess({
            home: root,
            defaultHome: join(root, "other-home"),
            assets: root,
            extensionDirectories: [extension],
            hostSocketPath: socketPath,
            extensionCallCredential: credential,
            command: [process.execPath, join(import.meta.dir, "../../src/page-server/main.ts")],
        });
        const response = await fetch(`${pageServer.url}x/acme.caller/editor/api/invoke`);
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
            value: { callerId: "acme.caller", extensionId: "acme.target", name: "echo", payload: { n: 1 } },
            credentialInEnvironment: false,
            credentialInArguments: false,
        });
    } finally {
        await pageServer?.close();
        await host.close();
        rmSync(root, { recursive: true, force: true });
    }
});
