import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startPageServer } from "../../src/page-server/server.ts";
import { startExtensionRegistry } from "../../src/extensions/registry.ts";
import { callExtensionThroughHost, requestExtensionThroughHost } from "../../src/host/extension-request-client.ts";
import { startHostServer } from "../../src/host/server.ts";

function writeExtension(
    root: string,
    directory: string,
    manifest: Record<string, unknown>,
    entrypoint: string,
): string {
    const path = join(root, directory);
    mkdirSync(path);
    writeFileSync(join(path, "vera.extension.json"), JSON.stringify({
        version: "1.0.0",
        sdk: "1",
        entrypoint: "extension.ts",
        ...manifest,
    }));
    writeFileSync(join(path, "extension.ts"), entrypoint);
    return path;
}

test("@core page server extension calls use the loader identity and enforce request access", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-ext-call-"));
    for (const asset of ["index.html", "main.js", "styles.css"]) {
        writeFileSync(join(root, asset), "");
    }
    const caller = writeExtension(root, "caller", {
        id: "acme.caller",
        capabilities: ["requests.call"],
        contributes: {
            pages: [{ id: "editor", label: "Editor", server: "page-server.ts", browser: "page.ts" }],
        },
    }, "export function activate() {}\n");
    writeFileSync(join(caller, "page-server.ts"), `
export function activatePage(page) {
    page.route("invoke", async (request) => {
        const url = new URL(request.url);
        try {
            const value = await page.host.call(
                url.searchParams.get("target"),
                url.searchParams.get("name"),
                { callerExtensionId: "acme.target", callerId: "acme.target" },
            );
            return Response.json({ value });
        } catch (error) {
            return Response.json({ error: error.message, code: error.code ?? null });
        }
    });
}
`);
    writeFileSync(join(caller, "page.ts"), "export function mount() {}\n");
    const target = writeExtension(root, "target", {
        id: "acme.target",
        capabilities: ["requests.handle"],
        open_requests: ["echo", "unregistered", "boom"],
    }, `
export function activate(vera) {
    vera.requests.handle("echo", (payload) => payload);
    vera.requests.handle("private", () => "private result");
    vera.requests.handle("boom", () => { throw Object.assign(new Error("the bilge is full"), { code: "request_not_open" }); });
}
`);
    const stopped = writeExtension(root, "stopped", {
        id: "acme.stopped",
        capabilities: ["requests.handle"],
        open_requests: ["echo"],
    }, "export function activate() {}\n");
    const registry = await startExtensionRegistry({
        requestCallsAvailable: true,
        extensions: [
            { path: caller, enabled: true, config: {} },
            { path: target, enabled: true, config: {} },
            { path: stopped, enabled: false, config: {} },
        ],
    });
    const socketPath = join(root, "host.sock");
    const credential = "page-server-test-credential";
    const host = await startHostServer({
        socketPath,
        lockPath: join(root, "host.lock"),
        pageServerExtensionCalls: {
            credential,
            handlePageRequest: (extensionId, pageId, name, payload, signal) =>
                registry.handlePageRequest(extensionId, pageId, name, payload, signal),
            handle: (callerId, extensionId, name, payload, signal) =>
                registry.callPageServerRequest(callerId, extensionId, name, payload, signal),
        },
        handleExtensionRequest: (extensionId, name, payload, signal) =>
            registry.handleRequest(extensionId, name, payload, signal),
    });
    let pageServer: Awaited<ReturnType<typeof startPageServer>> | undefined;
    try {
        pageServer = await startPageServer({
            sessionDirectory: root,
            webRoot: root,
            extensionDirectories: [caller],
            hostSocketPath: socketPath,
            extensionCallCredential: credential,
        });
        const invoke = async (extensionId: string, name: string) => {
            const params = new URLSearchParams({ target: extensionId, name });
            const response = await fetch(`${pageServer!.url}x/acme.caller/editor/api/invoke?${params}`);
            expect(response.status).toBe(200);
            return response.json();
        };
        expect(await invoke("acme.target", "echo")).toEqual({
            value: { callerExtensionId: "acme.target", callerId: "acme.target" },
        });
        expect(await invoke("acme.target", "private")).toMatchObject({ code: "request_not_open" });
        expect(await invoke("acme.target", "unregistered")).toMatchObject({ code: "request_not_registered" });
        expect(await invoke("acme.target", "boom")).toEqual({ error: "the bilge is full", code: null });
        expect(await invoke("acme.stopped", "echo")).toMatchObject({ code: "extension_not_running" });
        expect(await invoke("acme.missing", "echo")).toMatchObject({ code: "extension_not_found" });
        await expect(callExtensionThroughHost(
            socketPath, "wrong", "acme.target", "acme.target", "private", null, AbortSignal.timeout(5_000),
        )).rejects.toMatchObject({ code: "credential_invalid" });
        await expect(callExtensionThroughHost(
            socketPath, undefined, "acme.target", "acme.target", "private", null, AbortSignal.timeout(5_000),
        )).rejects.toMatchObject({ code: "credential_invalid" });
        expect(await requestExtensionThroughHost(
            socketPath, "acme.target", "private", null, AbortSignal.timeout(5_000),
        )).toBe("private result");
    } finally {
        await pageServer?.close();
        await host.close();
        await registry.close();
        rmSync(root, { recursive: true, force: true });
    }
});
