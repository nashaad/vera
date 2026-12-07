import { expect, test } from "bun:test";

import { diagnoseProviders } from "../../clients/provider-doctor.ts";
import type { StoredCredential } from "../../src/providers/auth-storage.ts";

function storage(credentials: Record<string, StoredCredential>) {
    return {
        getCredential: (provider: string) => credentials[provider],
    };
}

interface SentProbe {
    readonly url: string;
    readonly headers: Headers;
}

function recordingFetch(sent: SentProbe[]): typeof globalThis.fetch {
    return (async (input: string | URL | Request, init?: RequestInit) => {
        sent.push({
            url: String(input),
            headers: new Headers(init?.headers),
        });
        return new Response("{}", { status: 200 });
    }) as typeof globalThis.fetch;
}

test("a stored credential of the wrong kind does not stand in for an API key", async () => {
    const sent: SentProbe[] = [];
    const report = await diagnoseProviders(undefined, {
        authStorage: storage({
            openai: { type: "oauth", token: "stale-oauth-token" },
        }),
        env: { OPENAI_API_KEY: "environment-openai-key" },
        checkNetwork: true,
        fetch: recordingFetch(sent),
    });
    const openai = report.providers.find((provider) => provider.id === "openai");

    expect(openai).toMatchObject({
        connected: true,
        credentialSource: "env",
        envVar: "OPENAI_API_KEY",
        envVarPresent: true,
        endpoint: {
            baseUrl: "https://api.openai.com/v1",
            protocol: "openai-responses",
        },
        probe: {
            reachability: "authenticated",
            url: "https://api.openai.com/v1/models",
            status: 200,
        },
    });
    const probe = sent.find((request) =>
        request.url === "https://api.openai.com/v1/models"
    );
    expect(probe?.headers.get("authorization"))
        .toBe("Bearer environment-openai-key");
});

test("a stored API key is used ahead of the environment", async () => {
    const sent: SentProbe[] = [];
    const report = await diagnoseProviders(undefined, {
        authStorage: storage({
            openai: { type: "api_key", key: "stored-openai-key" },
        }),
        env: { OPENAI_API_KEY: "environment-openai-key" },
        checkNetwork: true,
        fetch: recordingFetch(sent),
    });
    const openai = report.providers.find((provider) => provider.id === "openai");

    expect(openai).toMatchObject({
        connected: true,
        credentialSource: "stored",
    });
    const probe = sent.find((request) =>
        request.url === "https://api.openai.com/v1/models"
    );
    expect(probe?.headers.get("authorization")).toBe("Bearer stored-openai-key");
});

test("no matching credential sends no authorization header", async () => {
    const sent: SentProbe[] = [];
    const report = await diagnoseProviders(undefined, {
        authStorage: storage({
            openai: { type: "oauth", token: "stale-oauth-token" },
        }),
        env: {},
        checkNetwork: true,
        fetch: recordingFetch(sent),
    });
    const openai = report.providers.find((provider) => provider.id === "openai");

    expect(openai).toMatchObject({
        connected: false,
        credentialSource: "none",
        envVarPresent: false,
    });
    const probe = sent.find((request) =>
        request.url === "https://api.openai.com/v1/models"
    );
    expect(probe?.headers.has("authorization")).toBe(false);
});

test("an optional-key provider is connected without a key", async () => {
    const sent: SentProbe[] = [];
    const report = await diagnoseProviders(undefined, {
        authStorage: storage({}),
        env: {},
        checkNetwork: true,
        fetch: recordingFetch(sent),
    });
    const omlx = report.providers.find((provider) => provider.id === "omlx");

    expect(omlx).toMatchObject({
        connected: true,
        credentialSource: "none",
        envVar: "OMLX_API_KEY",
        envVarPresent: false,
        endpoint: {
            baseUrl: "http://127.0.0.1:8000/v1",
            protocol: "openai-chat",
        },
    });
    const probe = sent.find((request) =>
        request.url === "http://127.0.0.1:8000/v1/models"
    );
    expect(probe?.headers.has("authorization")).toBe(false);
});

test("an optional-key provider sends a stored key when one exists", async () => {
    const sent: SentProbe[] = [];
    const report = await diagnoseProviders(undefined, {
        authStorage: storage({
            omlx: { type: "api_key", key: "local-key" },
        }),
        env: {},
        checkNetwork: true,
        fetch: recordingFetch(sent),
    });
    const omlx = report.providers.find((provider) => provider.id === "omlx");

    expect(omlx).toMatchObject({
        connected: true,
        credentialSource: "stored",
    });
    const probe = sent.find((request) =>
        request.url === "http://127.0.0.1:8000/v1/models"
    );
    expect(probe?.headers.get("authorization")).toBe("Bearer local-key");
});
