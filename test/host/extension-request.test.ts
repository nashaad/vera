import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { join } from "node:path";
import { startHostServer } from "../../src/host/server.ts";
import { parseHostRequest } from "../../src/host/protocol.ts";
import { callExtensionThroughHost, requestExtensionPageThroughHost, requestExtensionThroughHost } from "../../src/host/extension-request-client.ts";

test("extension requests need an extension, a name, and a payload", () => {
    expect(parseHostRequest(JSON.stringify({ type: "extension_request", extensionId: "vera.web-search", name: "providers", payload: null })))
        .toEqual({ type: "extension_request", extensionId: "vera.web-search", name: "providers", payload: null });
    expect(parseHostRequest(JSON.stringify({ type: "extension_request", extensionId: "vera.web-search", name: "providers" }))).toBeUndefined();
    expect(parseHostRequest(JSON.stringify({ type: "extension_request", extensionId: "vera.web-search", name: "", payload: 1 }))).toBeUndefined();
    expect(parseHostRequest(JSON.stringify({ type: "extension_request", name: "providers", payload: 1 }))).toBeUndefined();
});

test("extension calls validate their envelope without trusting extra caller fields", () => {
    const request = {
        type: "extension_call",
        credential: "proof",
        callerExtensionId: "example.caller",
        callerId: "example.target",
        extensionId: "example.target",
        name: "echo",
        payload: { callerExtensionId: "example.target" },
    };
    expect(parseHostRequest(JSON.stringify(request))).toEqual({
        type: "extension_call",
        credential: "proof",
        callerExtensionId: "example.caller",
        extensionId: "example.target",
        name: "echo",
        payload: { callerExtensionId: "example.target" },
    });
    expect(parseHostRequest(JSON.stringify({ ...request, credential: null }))).toEqual({
        type: "extension_call",
        callerExtensionId: "example.caller",
        extensionId: "example.target",
        name: "echo",
        payload: { callerExtensionId: "example.target" },
    });
    expect(parseHostRequest(JSON.stringify({ ...request, callerExtensionId: "" }))).toBeUndefined();
    expect(parseHostRequest(JSON.stringify({ ...request, name: "x".repeat(257) }))).toBeUndefined();
});

test("page requests validate bounded identifiers and discard extra fields", () => {
    const request = {
        type: "extension_page_request" as const, credential: "proof", extensionId: "example.crow",
        pageId: "nest", name: "echo", payload: { origin: "forged" }, origin: "forged",
    };
    const { origin: _origin, ...expected } = request;
    expect(parseHostRequest(JSON.stringify(request))).toEqual(expected);
    for (const field of ["extensionId", "pageId", "name"] as const) {
        expect(parseHostRequest(JSON.stringify({ ...request, [field]: "" }))).toBeUndefined();
        expect(parseHostRequest(JSON.stringify({ ...request, [field]: "x".repeat(257) }))).toBeUndefined();
        expect(parseHostRequest(JSON.stringify({ ...request, [field]: "x".repeat(256) }))).toBeDefined();
    }
    const { payload: _payload, ...missingPayload } = request;
    expect(parseHostRequest(JSON.stringify(missingPayload))).toBeUndefined();
    const { credential: _credential, ...withoutCredential } = expected;
    expect(parseHostRequest(JSON.stringify({ ...request, credential: "x".repeat(257) }))).toEqual(withoutCredential);
    expect(parseHostRequest(JSON.stringify({ ...request, credential: null }))).toEqual(withoutCredential);
});

test("page requests require page server credentials before dispatch", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-page-request-"));
    const socketPath = join(root, "host.sock");
    const calls: unknown[] = [];
    const server = await startHostServer({
        socketPath, lockPath: join(root, "host.lock"),
        pageServerExtensionCalls: {
            credential: "proof",
            handle: async () => { throw new Error("wrong handler"); },
            handlePageRequest: async (extensionId, pageId, name, payload) => {
                calls.push({ extensionId, pageId, name, payload });
                return "ok";
            },
        },
    });
    try {
        const request = (credential: string | undefined) => requestExtensionPageThroughHost(
            socketPath, credential, "example.crow", "nest", "echo", { origin: "forged" }, AbortSignal.timeout(5_000),
        );
        for (const credential of [undefined, "wrong", "", "x".repeat(257)]) {
            await expect(request(credential)).rejects.toMatchObject({ code: "credential_invalid" });
        }
        expect(calls).toEqual([]);
        expect(await request("proof")).toBe("ok");
        expect(calls).toEqual([{ extensionId: "example.crow", pageId: "nest", name: "echo", payload: { origin: "forged" } }]);
    } finally {
        await server.close();
        await rm(root, { recursive: true, force: true });
    }
});

test("@core extension call failures decode only known routing codes", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-ext-call-code-"));
    const socketPath = join(root, "host.sock");
    const responses = [
        { type: "extension_request_failed", message: "Host only", code: "host_process_only" },
        { type: "extension_request_failed", message: "Unknown", code: "forged" },
        { type: "extension_request_failed", message: "Handler failed" },
        { type: "extension_request_failed", message: "Legacy failed", code: "request_not_open" },
    ];
    const server = createServer((socket) => {
        socket.once("data", () => socket.end(`${JSON.stringify(responses.shift())}\n`));
    });
    await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(socketPath, resolve);
    });
    try {
        const signal = new AbortController().signal;
        const call = () => callExtensionThroughHost(socketPath, "proof", "example.caller", "example.target", "echo", null, signal);
        await expect(call()).rejects.toMatchObject({ code: "host_process_only", message: "Host only" });
        await expect(call()).rejects.toThrow("The host returned an invalid extension request error");
        const failure = await call().then(() => undefined, (error: Error & { code?: string }) => error);
        expect(failure?.message).toBe("Handler failed");
        expect(failure?.code).toBeUndefined();
        const legacy = await requestExtensionThroughHost(socketPath, "example.target", "echo", null, signal)
            .then(() => undefined, (error: Error & { code?: string }) => error);
        expect(legacy?.message).toBe("Legacy failed");
        expect(legacy?.code).toBeUndefined();
    } finally {
        await new Promise<void>((resolve, reject) => server.close((error) => error === undefined ? resolve() : reject(error)));
        await rm(root, { recursive: true, force: true });
    }
});

test("extension calls propagate cancellation to the host handler", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-ext-call-cancel-"));
    const socketPath = join(root, "host.sock");
    let started!: () => void;
    const startedPromise = new Promise<void>((resolve) => { started = resolve; });
    let aborted!: () => void;
    const abortedPromise = new Promise<void>((resolve) => { aborted = resolve; });
    const server = await startHostServer({
        socketPath,
        lockPath: join(root, "host.lock"),
        pageServerExtensionCalls: {
            credential: "proof",
            handlePageRequest: async () => null,
            handle: async (_callerId, _extensionId, _name, _payload, signal) => {
                await new Promise<void>((resolve) => {
                    signal.addEventListener("abort", () => { aborted(); resolve(); }, { once: true });
                    started();
                });
                return null;
            },
        },
    });
    try {
        const controller = new AbortController();
        const pending = callExtensionThroughHost(socketPath, "proof", "example.caller", "example.target", "slow", null, controller.signal);
        await startedPromise;
        controller.abort();
        await expect(pending).rejects.toThrow();
        await abortedPromise;
    } finally {
        await server.close();
        await rm(root, { recursive: true, force: true });
    }
});

test("extension requests return the answer, the refusal, or cancel", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-ext-req-"));
    const socketPath = join(root, "host.sock");
    let aborted!: () => void;
    const abortedPromise = new Promise<void>((resolve) => { aborted = resolve; });
    let started!: () => void;
    const startedPromise = new Promise<void>((resolve) => { started = resolve; });
    const server = await startHostServer({ socketPath, lockPath: join(root, "host.json"),
        handleExtensionRequest: async (extensionId, name, payload, signal) => {
            if (name === "echo") return { extensionId, payload };
            if (name === "slow") {
                started();
                await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
                aborted();
                return null;
            }
            throw new Error(`No ${name} here`);
        } });
    try {
        expect(await requestExtensionThroughHost(socketPath, "example.a", "echo", { n: 1 }, new AbortController().signal))
            .toEqual({ extensionId: "example.a", payload: { n: 1 } });
        const refused = await requestExtensionThroughHost(socketPath, "example.a", "nope", null, new AbortController().signal)
            .then(() => "answered", (error: Error) => error.message);
        expect(refused).toBe("No nope here");
        const controller = new AbortController();
        const pending = requestExtensionThroughHost(socketPath, "example.a", "slow", null, controller.signal);
        await startedPromise;
        controller.abort();
        expect(await pending.then(() => "answered", () => "cancelled")).toBe("cancelled");
        await abortedPromise;
    } finally { await server.close(); await rm(root, { recursive: true, force: true }); }
});

test("extension requests honour a reply line limit when one is given", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-ext-req-limit-"));
    const socketPath = join(root, "host.sock");
    const server = await startHostServer({ socketPath, lockPath: join(root, "host.json"),
        handleExtensionRequest: async (_extensionId, name) => {
            if (name === "big") return "x".repeat(20_000);
            return "y".repeat(100);
        } });
    try {
        const limited = await requestExtensionThroughHost(socketPath, "example.a", "big", null, new AbortController().signal, { maxLineBytes: 4_096 })
            .then(() => "answered", (error: Error) => error.message);
        expect(limited).toContain("line exceeds maximum size");
        expect(await requestExtensionThroughHost(socketPath, "example.a", "big", null, new AbortController().signal))
            .toBe("x".repeat(20_000));
        expect(await requestExtensionThroughHost(socketPath, "example.a", "small", null, new AbortController().signal, { maxLineBytes: 4_096 }))
            .toBe("y".repeat(100));
    } finally { await server.close(); await rm(root, { recursive: true, force: true }); }
});
