import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startExtensionRegistry } from "../../src/extensions/registry.ts";
import { ExtensionRequestError, isExtensionRequestErrorCode, type ExtensionRequestErrorCode } from "../../src/extensions/request-error.ts";

test("@core request access uses the calling manifest and target declarations", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-request-access-"));
    const create = (id: string, capabilities: string[], source: string, openRequests: string[] = [], enabled = true) => {
        const path = join(root, id);
        mkdirSync(path);
        writeFileSync(join(path, "vera.extension.json"), JSON.stringify({ id, version: "1", sdk: "1", entrypoint: "extension.js", capabilities, open_requests: openRequests }));
        writeFileSync(join(path, "extension.js"), source);
        return { path, enabled, config: {} };
    };
    const target = create("test.target", ["requests.handle", "requests.call"], `
        export function activate(vera) {
            vera.requests.handle("open", payload => payload);
            vera.requests.handle("context", (payload, context) => ({ payload, origin: context.origin, caller: context.caller ?? null, hasCaller: Object.hasOwn(context, "caller"), signal: context.signal instanceof AbortSignal }));
            vera.requests.handle("self-context", () => vera.requests.call("test.target", "context", { caller: "forged" }));
            vera.requests.handle("private", () => "secret");
            vera.requests.handle("self", () => vera.requests.call("test.target", "private"));
            vera.requests.handle("throw", () => { const e = new Error("handler failed"); e.code = "credential_invalid"; throw e; });
            vera.requests.handle("large", () => "a".repeat(1000001));
            vera.requests.handle("wait", (_payload, { signal }) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("stopped")))));
        }
    `, ["open", "context", "missing", "throw", "large", "wait"]);
    const caller = create("test.caller", ["requests.handle", "requests.call"], `
        export function activate(vera) {
            vera.requests.handle("relay", payload => vera.requests.call("test.target", payload.name, payload));
        }
    `);
    const noCapability = create("test.nocap", ["requests.handle"], `export function activate(vera) { vera.requests.handle("relay", () => vera.requests.call("test.target", "open")); }`);
    const activating = create("test.activating", ["requests.handle", "requests.call"], `
        export async function activate(vera) {
            let message;
            try { await vera.requests.call("test.target", "open"); } catch (error) { message = error.message; }
            vera.requests.handle("status", () => message);
        }
    `);
    const disabled = create("test.disabled", ["requests.handle"], "export function activate() {}", [], false);
    const failed = create("test.failed", ["requests.handle"], "export function activate() { throw new Error('failed'); }");
    const registry = await startExtensionRegistry({
        extensions: [target, caller, noCapability, activating, disabled, failed],
        knownExtensionIds: ["test.included-disabled"],
        requestCallsAvailable: true,
    });
    const signal = new AbortController().signal;
    const call = (callerId: string, targetId: string, name: string, payload: any = null) => registry.callRequest(callerId, targetId, name, payload, signal);
    const code = async (promise: Promise<unknown>, expected: ExtensionRequestErrorCode) => {
        try { await promise; throw new Error("expected rejection"); } catch (error) {
            expect(error).toBeInstanceOf(ExtensionRequestError);
            expect((error as ExtensionRequestError).code).toBe(expected);
        }
    };
    try {
        expect(await call("test.caller", "test.target", "open", { crow: 1 })).toEqual({ crow: 1 });
        const forged = { name: "context", caller: "test.target", callerExtensionId: "test.target", origin: { kind: "extension-page", extensionId: "test.target", pageId: "notes" } };
        expect(await registry.handleRequest("test.caller", "relay", forged, signal)).toEqual({
            payload: forged, origin: { kind: "host-extension" }, caller: "test.caller", hasCaller: true, signal: true,
        });
        expect(await registry.handleRequest("test.target", "context", forged, signal)).toEqual({
            payload: forged, origin: { kind: "host" }, caller: null, hasCaller: false, signal: true,
        });
        expect(await registry.callAnnexRequest("test.caller", "test.target", "context", forged, signal)).toEqual({
            payload: forged, origin: { kind: "annex-page-server" }, caller: "test.caller", hasCaller: true, signal: true,
        });
        expect(await registry.handleRequest("test.target", "self-context", null, signal)).toEqual({
            payload: { caller: "forged" }, origin: { kind: "host-extension" }, caller: "test.target", hasCaller: true, signal: true,
        });
        expect(await registry.handleRequest("test.caller", "relay", { name: "open", crow: 1 }, signal))
            .toEqual({ name: "open", crow: 1 });
        expect(await call("test.target", "test.target", "private")).toBe("secret");
        expect(await registry.handleRequest("test.target", "self", null, signal)).toBe("secret");
        expect(await registry.handleRequest("test.activating", "status", null, signal)).toBe("Extension registry is not ready");
        await code(call("test.caller", "test.target", "private"), "request_not_open");
        await code(registry.handleRequest("test.caller", "relay", { name: "private", callerExtensionId: "test.target" }, signal), "request_not_open");
        await code(call("test.caller", "test.target", "missing"), "request_not_registered");
        await code(call("test.caller", "test.unknown", "open"), "extension_not_found");
        await code(call("test.caller", "test.disabled", "open"), "extension_not_running");
        await code(call("test.caller", "test.included-disabled", "open"), "extension_not_running");
        await code(call("test.caller", "test.failed", "open"), "extension_not_running");
        await expect(call("test.nocap", "test.unknown", "open")).rejects.toThrow("did not declare requests.call");
        await expect(call("test.caller", "test.target", "large")).rejects.toThrow("invalid result");
        const controller = new AbortController();
        const pending = registry.callRequest("test.caller", "test.target", "wait", null, controller.signal);
        controller.abort();
        await expect(pending).rejects.toThrow();
        expect(isExtensionRequestErrorCode("credential_invalid")).toBe(true);
        expect(isExtensionRequestErrorCode("host_process_only")).toBe(true);
        expect(isExtensionRequestErrorCode("forged")).toBe(false);
        await expect(call("test.nocap", "test.target", "open")).rejects.toThrow("did not declare requests.call");
        await expect(registry.handleRequest("test.nocap", "relay", null, signal)).rejects.toThrow("did not declare requests.call");
        try { await call("test.caller", "test.target", "throw"); throw new Error("expected rejection"); } catch (error) {
            expect((error as Error).message).toBe("handler failed");
            expect((error as { code?: string }).code).toBeUndefined();
        }
    } finally {
        await registry.close();
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core extension request timeout aborts the handler", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-request-timeout-"));
    const create = (id: string, capabilities: string[], source: string, openRequests: string[] = []) => {
        const path = join(root, id);
        mkdirSync(path);
        writeFileSync(join(path, "vera.extension.json"), JSON.stringify({
            id, version: "1", sdk: "1", entrypoint: "extension.js", capabilities, open_requests: openRequests,
        }));
        writeFileSync(join(path, "extension.js"), source);
        return { path, enabled: true, config: {} };
    };
    const target = create("test.target", ["requests.handle"], `
        export function activate(vera) {
            let aborted = false;
            vera.requests.handle("wait", (_payload, { signal }) => new Promise(resolve => {
                signal.addEventListener("abort", () => { aborted = signal.aborted; resolve(null); }, { once: true });
            }));
            vera.requests.handle("status", () => aborted);
        }
    `, ["wait"]);
    const caller = create("test.caller", ["requests.call"], "export function activate() {}");
    const registry = await startExtensionRegistry({
        extensions: [target, caller], requestCallsAvailable: true, requestTimeoutMs: 25,
    });
    try {
        const signal = new AbortController().signal;
        await expect(registry.callRequest("test.caller", "test.target", "wait", null, signal))
            .rejects.toThrow("Extension test.target request wait timed out after 25ms");
        expect(await registry.handleRequest("test.target", "status", null, signal)).toBe(true);
    } finally {
        await registry.close();
        rmSync(root, { recursive: true, force: true });
    }
});
