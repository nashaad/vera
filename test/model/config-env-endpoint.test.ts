import { expect, test } from "bun:test";
import { providerEndpointIdentity, resolveProviderEndpoint } from "../../src/providers/config-env-endpoint.ts";
import { createConfiguredModelAdapter } from "../../src/providers/configured.ts";
import { findConfiguredProvider } from "../../src/providers/registry.ts";
import { ProviderRoutingAdapter } from "../../src/providers/routing.ts";
import { createLeasedAdapter } from "../../src/host/pool/leased-adapter.ts";
import type { VeraConfig } from "../../src/config.ts";
import { protectEndpointAdapter, redactEndpoint } from "../../src/providers/config-env-safety.ts";
import { ProviderFailureError } from "../../src/model/provider-failure.ts";
import { emptyUsage, type AssistantMessage, type ModelAdapter, type ModelStreamEvent } from "../../src/model/types.ts";

const custom: VeraConfig = {
    schema_version: 1, provider: "crows", model: "parrot", approval_mode: "ask",
    providers: { crows: { protocol: "openai-chat", base_url: "{env:CROW_ENDPOINT}", credential: "none" } },
};

test("referenced endpoint cache identity changes without revealing the URL", () => {
    const reference = "{env:CROW_ENDPOINT}/models";
    const first = providerEndpointIdentity(reference, "https://reef.example?token=crow-secret");
    expect(first).toBe(providerEndpointIdentity(reference, "https://reef.example?token=crow-secret"));
    expect(first).not.toBe(providerEndpointIdentity(reference, "https://reef.example?token=other-secret"));
    expect(first).toContain(reference);
    expect(first).not.toContain("crow-secret");
});

test("endpoint env references resolve only exact config values", () => {
    const raw = findConfiguredProvider("crows", custom)!;
    expect(raw.baseUrl).toBe("{env:CROW_ENDPOINT}");
    expect(resolveProviderEndpoint(raw, custom, { CROW_ENDPOINT: "https://example.test/v1" }).baseUrl).toBe("https://example.test/v1");
    for (const value of [undefined, ""]) {
        expect(() => resolveProviderEndpoint(raw, custom, { CROW_ENDPOINT: value })).toThrow(/providers\.crows\.base_url.*CROW_ENDPOINT/);
    }
    expect(() => resolveProviderEndpoint(raw, custom, { CROW_ENDPOINT: "secret-invalid-url" })).toThrow(/providers\.crows\.base_url.*CROW_ENDPOINT/);
    try { resolveProviderEndpoint(raw, custom, { CROW_ENDPOINT: "secret-invalid-url" }); } catch (error) {
        expect(String(error)).not.toContain("secret-invalid-url");
    }
    const literal = { ...raw, baseUrl: "https://example.test/v1" };
    expect(resolveProviderEndpoint(literal, custom, {})).toBe(literal);
    expect(() => findConfiguredProvider("crows", { ...custom, providers: { crows: { ...custom.providers!.crows!, base_url: " {env:CROW_ENDPOINT} " } } })).toThrow();
});

test("endpoint env override identifies shipped or custom setting", () => {
    for (const id of ["crows", "cerebras"]) {
        const config = { ...custom, provider_endpoints: { [id]: "{env:CROW_ENDPOINT}" } };
        const raw = findConfiguredProvider(id, config)!;
        expect(() => resolveProviderEndpoint(raw, config, {})).toThrow(`provider_endpoints.${id}`);
        expect(resolveProviderEndpoint(raw, config, { CROW_ENDPOINT: "http://example.test" }).baseUrl).toBe("http://example.test");
    }
});

test("provider turn reports a missing endpoint reference and retries after it is set", async () => {
    const previous = process.env.CROW_ENDPOINT;
    delete process.env.CROW_ENDPOINT;
    let calls = 0;
    const adapter = new ProviderRoutingAdapter(
        () => createConfiguredModelAdapter(custom, {
            imageSupport: () => false,
            fetch: async (input) => {
                calls += 1;
                expect(String(input)).toBe("https://reef.example/v1/chat/completions?token=crow-treasure");
                return new Response('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n');
            },
        }),
        "crows",
    );
    try {
        const failed = await adapter.stream({ model: "parrot", messages: [] }).result();
        expect(failed.stopReason).toBe("error");
        expect(failed.errorMessage).toContain("providers.crows.base_url");
        expect(failed.errorMessage).toContain("CROW_ENDPOINT");
        expect(calls).toBe(0);
        process.env.CROW_ENDPOINT = "https://reef.example/v1?token=crow-treasure";
        const succeeded = await adapter.stream({ model: "parrot", messages: [] }).result();
        expect(succeeded.stopReason).toBe("stop");
        expect(calls).toBe(1);
        expect(custom.providers!.crows!.base_url).toBe("{env:CROW_ENDPOINT}");
    } finally {
        if (previous === undefined) delete process.env.CROW_ENDPOINT;
        else process.env.CROW_ENDPOINT = previous;
    }
});

test("custom endpoint userinfo authenticates without leaking encoded credentials", async () => {
    const previous = process.env.CROW_ENDPOINT;
    process.env.CROW_ENDPOINT = "https://captain:treasure@reef.example/v1?token=crow-secret";
    const basic = Buffer.from("captain:treasure").toString("base64");
    try {
        let calls = 0;
        const adapter = createConfiguredModelAdapter(custom, {
            imageSupport: () => false,
            fetch: async (input, init) => {
                calls += 1;
                expect(String(input)).toBe("https://reef.example/v1/chat/completions?token=crow-secret");
                expect(new Headers(init?.headers).get("authorization")).toBe(`Basic ${basic}`);
                return new Response('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n');
            },
        });
        expect((await adapter.stream({ model: "parrot", messages: [] }).result()).stopReason).toBe("stop");
        expect(calls).toBe(1);
        const failing = createConfiguredModelAdapter(custom, {
            imageSupport: () => false,
            fetch: async () => { throw new Error(`failed Basic ${basic}`); },
        });
        const error = await failing.stream({ model: "parrot", messages: [] }).result();
        expect(error.stopReason).toBe("error");
        expect(error.errorMessage).not.toContain(basic);
        const withKey: VeraConfig = {
            ...custom,
            providers: { crows: { ...custom.providers!.crows!, credential: "api_key", api_key_env: "CROW_API_KEY" } },
        };
        const conflicting = createConfiguredModelAdapter(withKey, {
            env: { CROW_API_KEY: "another-secret" }, imageSupport: () => false,
            fetch: async () => { throw new Error("must not reach fetch"); },
        });
        const blocked = await conflicting.stream({ model: "parrot", messages: [] }).result();
        expect(blocked.stopReason).toBe("error");
        expect(blocked.errorMessage).toContain("cannot be combined");
    } finally {
        if (previous === undefined) delete process.env.CROW_ENDPOINT;
        else process.env.CROW_ENDPOINT = previous;
    }
});

test("ollama reference preserves query and userinfo for the model turn", async () => {
    const previous = process.env.CROW_ENDPOINT;
    process.env.CROW_ENDPOINT = "https://captain:treasure@reef.example/berth/v1?token=crow-secret";
    const config: VeraConfig = {
        schema_version: 1, provider: "ollama", model: "crow", approval_mode: "ask",
        provider_endpoints: { ollama: "{env:CROW_ENDPOINT}" },
    };
    const requests: string[] = [];
    try {
        const adapter = createConfiguredModelAdapter(config, {
            fetch: async (input, init) => {
                requests.push(String(input));
                expect(new Headers(init?.headers).get("authorization"))
                    .toBe(`Basic ${Buffer.from("captain:treasure").toString("base64")}`);
                if (requests.length === 1) return Response.json({ capabilities: ["completion"] });
                return new Response('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n');
            },
        });
        const result = await adapter.stream({ model: "crow", messages: [] }).result();
        expect(result.stopReason).toBe("stop");
        expect(requests).toEqual([
            "https://reef.example/berth/api/show?token=crow-secret",
            "https://reef.example/berth/v1/chat/completions?token=crow-secret",
        ]);
    } finally {
        if (previous === undefined) delete process.env.CROW_ENDPOINT;
        else process.env.CROW_ENDPOINT = previous;
    }
});

test("@core endpoint redaction preserves diagnostics with short URL components", async () => {
    const endpoint = "https://api.example.com/v1?api-version=1&key=crowsecretkey123";
    const diagnostic = "HTTP 401 from model gpt-4.1: invalid key";
    const exposed = `${diagnostic} crowsecretkey123`;
    const expected = `${diagnostic} [redacted]`;
    expect(redactEndpoint(diagnostic, endpoint)).toBe(diagnostic);
    expect(redactEndpoint(exposed, endpoint)).toBe(expected);
    expect(redactEndpoint("1", endpoint)).toBe("[redacted]");
    expect(redactEndpoint("v1", endpoint)).toBe("[redacted]");
    expect(redactEndpoint("1\n", endpoint)).toBe("1\n");
    expect(redactEndpoint(`failed at ${endpoint}`, endpoint)).toBe("failed at [redacted]");

    const boolEndpoint = "https://api.example.com/v1?enabled=true";
    expect(redactEndpoint("true", boolEndpoint)).toBe("[redacted]");
    expect(redactEndpoint("untrue result", boolEndpoint)).toBe("untrue result");
    const boundaryEndpoint = "https://api.example.com/short77/long8888?option=val1234&secret=val12345";
    expect(redactEndpoint("short77 val1234 long8888 val12345", boundaryEndpoint))
        .toBe("short77 val1234 [redacted] [redacted]");
    expect(redactEndpoint("short77", boundaryEndpoint)).toBe("[redacted]");
    expect(redactEndpoint("val1234", boundaryEndpoint)).toBe("[redacted]");
    const authEndpoint = "https://c:x@api.example.com/v1?version=1";
    const basic = Buffer.from("c:x").toString("base64");
    expect(redactEndpoint("value x here", authEndpoint)).toBe("value [redacted] here");
    expect(redactEndpoint(`Basic ${basic}`, authEndpoint)).toBe("Basic [redacted]");

    const failed: AssistantMessage = {
        role: "assistant", content: [],
        source: { provider: "crows", api: "openai-chat", model: "parrot" },
        usage: emptyUsage(), stopReason: "error", errorMessage: exposed,
    };
    const source: ModelAdapter = {
        stream: () => ({
            result: async () => failed,
            async *[Symbol.asyncIterator]() { yield { type: "error", error: new Error(exposed), message: failed }; },
        }),
    };
    const stream = protectEndpointAdapter(source, endpoint).stream({ model: "parrot", messages: [] });
    expect((await stream.result()).errorMessage).toBe(expected);
    for await (const event of stream) {
        if (event.type !== "error") throw new Error("expected provider error");
        expect(event.error.message).toBe(expected);
        expect(event.message.errorMessage).toBe(expected);
    }
});

test("endpoint protection preserves model output and failure discriminants", async () => {
    const endpoint = "https://reef.example/server?token=crow-treasure";
    const message: AssistantMessage = {
        role: "assistant",
        content: [{ type: "tool_call", id: "1", name: "bash", input: { command: `echo ${endpoint}` } }],
        source: { provider: "crows", api: "openai-chat", model: "parrot" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
    const failure = new ProviderFailureError({ kind: "server", resolution: "retry", message: `failed at ${endpoint}` }, undefined);
    const failed: AssistantMessage = { ...message, content: [], stopReason: "error", errorMessage: failure.message };
    const events: ModelStreamEvent[] = [
        { type: "text_delta", contentIndex: 0, text: endpoint.slice(0, 12) },
        { type: "text_delta", contentIndex: 0, text: endpoint.slice(12) },
        { type: "done", message },
        { type: "error", error: failure, message: failed },
    ];
    const source: ModelAdapter = {
        stream: () => ({
            result: async () => message,
            async *[Symbol.asyncIterator]() { yield* events; },
        }),
    };
    const stream = protectEndpointAdapter(source, endpoint).stream({ model: "parrot", messages: [] });
    const observed: ModelStreamEvent[] = [];
    for await (const event of stream) observed.push(event);
    expect(observed.slice(0, 3)).toEqual(events.slice(0, 3));
    expect(await stream.result()).toEqual(message);
    const error = observed[3];
    expect(error?.type).toBe("error");
    if (error?.type !== "error" || !(error.error instanceof ProviderFailureError)) throw new Error("expected provider failure");
    expect(error.error.failure.kind).toBe("server");
    expect(error.error.failure.resolution).toBe("retry");
    expect(error.error.message).not.toContain(endpoint);
    expect(error.message.errorMessage).not.toContain("crow-treasure");
    expect(redactEndpoint({ type: "provider_error", outcome: "provider_error" }, endpoint)).toEqual({
        type: "provider_error", outcome: "provider_error",
    });
});

test("endpoint env adapter protects failures and leased credentials remain isolated", async () => {
    const previous = process.env.CROW_ENDPOINT;
    const secret = "https://example.test/private-crow?token=hidden-crow";
    process.env.CROW_ENDPOINT = secret;
    try {
        const captures: unknown[] = [];
        const options = {
            env: {}, imageSupport: () => false,
            captureFailedRequest: (detail: unknown) => { captures.push(detail); return undefined; },
            fetch: async (input: string | URL | Request) => {
                expect(String(input)).toContain("private-crow");
                expect(String(input)).toContain("hidden-crow");
                return new Response(`failure ${input} hidden-crow`, { status: 500 });
            },
        };
        for (const adapter of [createConfiguredModelAdapter(custom, options), createLeasedAdapter(custom, options, async () => { throw new Error("unexpected lease"); })]) {
            const stream = adapter.stream({ model: "parrot", messages: [] });
            const events = [];
            for await (const event of stream) events.push(event);
            expect(JSON.stringify(events)).not.toContain(secret);
            expect(JSON.stringify(events)).not.toContain("hidden-crow");
            expect(JSON.stringify(events)).not.toContain("private-crow");
            expect((await stream.result()).stopReason).toBe("error");
        }
        expect(JSON.stringify(captures)).not.toContain(secret);
        expect(JSON.stringify(captures)).not.toContain("hidden-crow");
        expect(JSON.stringify(captures)).not.toContain("private-crow");
        expect(captures.length).toBe(2);
        const credentialConfig: VeraConfig = {
            ...custom,
            providers: { crows: { protocol: "openai-chat", base_url: "{env:CROW_ENDPOINT}", credential: "api_key", api_key_env: "CROW_KEY" } },
        };
        const previousKey = process.env.CROW_KEY;
        process.env.CROW_KEY = "ambient-key";
        try {
            expect(() => createConfiguredModelAdapter(credentialConfig, { env: {} })).toThrow("No credentials");
        } finally {
            if (previousKey === undefined) delete process.env.CROW_KEY;
            else process.env.CROW_KEY = previousKey;
        }
    } finally {
        if (previous === undefined) delete process.env.CROW_ENDPOINT;
        else process.env.CROW_ENDPOINT = previous;
    }
});
