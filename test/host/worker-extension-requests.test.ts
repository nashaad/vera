import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ExtensionRequestError } from "../../src/extensions/request-error.ts";
import { startExtensionRegistry } from "../../src/extensions/registry.ts";
import { startWorkerExtensions } from "../../src/host/worker/extensions.ts";

test("@core extension calls in workers reject with a host-process-only error", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-worker-request-"));
    const extension = join(root, "extension");
    mkdirSync(extension);
    writeFileSync(join(extension, "vera.extension.json"), JSON.stringify({
        id: "acme.worker",
        version: "1",
        sdk: "1",
        entrypoint: "extension.js",
        capabilities: ["requests.handle", "requests.call"],
    }));
    writeFileSync(join(extension, "extension.js"), `
export async function activate(vera) {
    let activationError;
    try {
        await vera.requests.call("acme.worker", "private");
    } catch (error) {
        activationError = { code: error.code, message: error.message };
    }
    vera.requests.handle("activation", () => activationError);
    vera.requests.handle("relay", () => vera.requests.call("acme.worker", "private"));
    vera.requests.handle("private", () => "worker handler ran");
}
`);
    const withoutCapability = join(root, "without-capability");
    mkdirSync(withoutCapability);
    writeFileSync(join(withoutCapability, "vera.extension.json"), JSON.stringify({
        id: "acme.nocap",
        version: "1",
        sdk: "1",
        entrypoint: "extension.js",
        capabilities: ["requests.handle"],
    }));
    writeFileSync(join(withoutCapability, "extension.js"), `
export function activate(vera) {
    vera.requests.handle("relay", () => vera.requests.call("acme.worker", "private"));
}
`);
    const entries = [
        { path: extension, enabled: true, config: {} },
        { path: withoutCapability, enabled: true, config: {} },
    ];
    const worker = await startWorkerExtensions(entries, root);
    const unbound = await startExtensionRegistry({ extensions: entries });
    try {
        expect(worker.activationFailure).toBeUndefined();
        expect(worker.startFailure).toBeUndefined();
        const registry = worker.registry;
        expect(registry).toBeDefined();
        if (registry === undefined) throw new Error("Worker extension registry did not start");
        const signal = new AbortController().signal;
        const message = "Extension request calls are only available in the host process";
        expect(await registry.handleRequest("acme.worker", "activation", null, signal)).toEqual({
            code: "host_process_only",
            message,
        });
        await expect(registry.handleRequest("acme.nocap", "relay", null, signal))
            .rejects.toThrow("Extension did not declare requests.call");
        await expect(unbound.handleRequest("acme.worker", "relay", null, signal))
            .rejects.toMatchObject({ code: "host_process_only", message });
        for (const call of [
            () => registry.handleRequest("acme.worker", "relay", null, signal),
            () => registry.callRequest("acme.worker", "acme.worker", "private", null, signal),
        ]) {
            try {
                await call();
                throw new Error("Expected worker request to reject");
            } catch (error) {
                expect(error).toBeInstanceOf(ExtensionRequestError);
                expect(error).toMatchObject({ code: "host_process_only", message });
            }
        }
    } finally {
        await unbound.close();
        await worker.registry?.close();
        rmSync(root, { recursive: true, force: true });
    }
});
