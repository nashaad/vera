import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import { isLoopbackHostname, isSecureCredentialUrl } from "../../src/net/loopback.ts";
import { urlOpenerCommand } from "../../src/url-opener.ts";
import {
    REFRESH_TIMEOUT_MS,
    TokenStore,
    type StoredToken,
} from "./tokens.ts";

export { TokenStore } from "./tokens.ts";
export type { StoredToken } from "./tokens.ts";

export interface AuthorizationEndpoints {
    readonly authorizationEndpoint: string;
    readonly tokenEndpoint: string;
    readonly registrationEndpoint?: string;
    readonly resource: string;
}

export class McpOAuthError extends Error {}

// Its message is a whole sentence that names the server.
export class McpSignInRefused extends McpOAuthError {}

function refusalSentence(serverName: string, code: string | null, description: string | null): string {
    const refused = code === "access_denied";
    const what = `${serverName} sign-in ${refused ? "was refused" : "failed"} in the browser`;
    if (description !== null) return `${what}: ${description.replace(/\.+$/, "")}.`;
    return refused ? `${what}.` : `${what} with the error "${code}".`;
}

export function describeSignInFailure(serverName: string, error: unknown): string {
    if (error instanceof McpSignInRefused) return error.message;
    return `Sign-in for ${serverName} failed: ${error instanceof Error ? error.message : String(error)}`;
}

export async function discoverAuthorization(
    url: string,
    signal?: AbortSignal,
): Promise<AuthorizationEndpoints> {
    const probe = await fetch(url, {
        method: "POST",
        headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 0, method: "initialize" }),
        signal: signal ?? null,
    });
    const metadataUrls: string[] = [];
    const challenge = probe.headers.get("www-authenticate") ?? "";
    const named = /resource_metadata="([^"]+)"/.exec(challenge);
    if (named !== null) {
        metadataUrls.push(named[1]!);
    }
    const parsed = new URL(url);
    metadataUrls.push(
        `${parsed.origin}/.well-known/oauth-protected-resource${parsed.pathname.replace(/\/$/, "")}`,
        `${parsed.origin}/.well-known/oauth-protected-resource`,
    );
    const resourceMetadata = await firstJson(metadataUrls, signal) as {
        resource?: unknown;
        authorization_servers?: readonly unknown[];
    } | undefined;
    const authorizationServer = resourceMetadata?.authorization_servers?.[0];
    if (typeof authorizationServer !== "string") {
        throw new McpOAuthError(
            `no authorization server discovered for ${url}`,
        );
    }
    const asUrl = new URL(authorizationServer);
    const serverMetadata = await firstJson([
        `${asUrl.origin}/.well-known/oauth-authorization-server${asUrl.pathname.replace(/\/$/, "")}`,
        `${asUrl.origin}/.well-known/oauth-authorization-server`,
    ], signal) as {
        authorization_endpoint?: unknown;
        token_endpoint?: unknown;
        registration_endpoint?: unknown;
    } | undefined;
    if (
        typeof serverMetadata?.authorization_endpoint !== "string"
        || typeof serverMetadata.token_endpoint !== "string"
    ) {
        throw new McpOAuthError(
            `authorization server ${authorizationServer} has no usable metadata`,
        );
    }
    assertDiscoveredEndpoint("authorization", serverMetadata.authorization_endpoint, parsed);
    assertDiscoveredEndpoint("token", serverMetadata.token_endpoint, parsed);
    if (typeof serverMetadata.registration_endpoint === "string") {
        assertDiscoveredEndpoint("registration", serverMetadata.registration_endpoint, parsed);
    }
    const resource = resourceMetadata?.resource;
    if (typeof resource === "string" && !coversServer(resource, parsed)) {
        throw new McpOAuthError(
            `${url} asks for a token for another server, ${resource}`,
        );
    }
    return {
        authorizationEndpoint: serverMetadata.authorization_endpoint,
        tokenEndpoint: serverMetadata.token_endpoint,
        ...(typeof serverMetadata.registration_endpoint === "string"
            ? { registrationEndpoint: serverMetadata.registration_endpoint }
            : {}),
        resource: typeof resource === "string" ? resource : url,
    };
}

// Plain http is only for a server the user configured over http.
function assertDiscoveredEndpoint(kind: string, endpoint: string, server: URL): void {
    assertSecureEndpoint(kind, endpoint);
    if (server.protocol === "https:" && new URL(endpoint).protocol !== "https:") {
        throw new McpOAuthError(`${kind} endpoint ${endpoint} must use https`);
    }
}

// The token goes to `server`, so it must be one issued for it: the same origin,
// and the same path or a parent of it.
function coversServer(resource: string, server: URL): boolean {
    if (!URL.canParse(resource)) return false;
    const named = new URL(resource);
    const folder = (path: string) => path.endsWith("/") ? path : `${path}/`;
    return named.origin === server.origin
        && folder(server.pathname).startsWith(folder(named.pathname));
}

export interface LoginOptions {
    readonly serverName: string;
    readonly serverUrl: string;
    readonly store: TokenStore;
    readonly clientId?: string;
    readonly authorizationEndpoint?: string;
    readonly userScope?: readonly string[];
    readonly redirectUri?: string;
    readonly revokeUrl?: string;
    readonly openUrl?: (url: string) => void | Promise<void>;
    readonly timeoutMs?: number;
    readonly signal?: AbortSignal;
}

export async function loginServer(options: LoginOptions): Promise<StoredToken> {
    let endpoints: AuthorizationEndpoints;
    try {
        endpoints = await discoverAuthorization(
            options.serverUrl,
            options.signal,
        );
    } catch (error) {
        throw new McpOAuthError(
            `could not reach ${options.serverUrl}: ${describeFetchError(error)}`,
        );
    }
    if (options.revokeUrl !== undefined) {
        assertSameOrigin(options.revokeUrl, [
            options.serverUrl,
            endpoints.authorizationEndpoint,
            endpoints.tokenEndpoint,
        ]);
    }
    if (options.authorizationEndpoint !== undefined) {
        assertOverrideOrigin(options.authorizationEndpoint, endpoints);
    }
    const state = randomToken();
    const { servers, redirectUri, code } = await waitForCallback(
        options.serverName,
        state,
        options.timeoutMs ?? 300_000,
        options.redirectUri,
        options.signal,
    );
    try {
        const clientId = options.clientId
            ?? await registerClient(endpoints, redirectUri, options.signal);
        const verifier = randomToken();
        const authorizeUrl = new URL(
            options.authorizationEndpoint ?? endpoints.authorizationEndpoint,
        );
        const params: Record<string, string> = {
            response_type: "code",
            client_id: clientId,
            redirect_uri: redirectUri,
            state,
            code_challenge: await pkceChallenge(verifier),
            code_challenge_method: "S256",
            resource: endpoints.resource,
        };
        if (options.userScope !== undefined && options.userScope.length > 0) {
            params.scope = "";
            params.user_scope = options.userScope.join(",");
        }
        authorizeUrl.search = new URLSearchParams(params).toString();
        await (options.openUrl ?? openInBrowser)(authorizeUrl.toString());
        const token = await exchangeToken(endpoints.tokenEndpoint, {
            grant_type: "authorization_code",
            code: await code,
            redirect_uri: redirectUri,
            client_id: clientId,
            code_verifier: verifier,
            resource: endpoints.resource,
        }, clientId, endpoints.resource, options.signal);
        const stored: StoredToken = {
            ...token,
            serverUrl: options.serverUrl,
            ...(options.revokeUrl === undefined
                ? {}
                : { revokeUrl: options.revokeUrl }),
        };
        options.store.write(options.serverName, stored);
        return stored;
    } finally {
        for (const server of servers) server.close();
    }
}

export async function freshAccessToken(
    store: TokenStore,
    serverName: string,
    serverUrl: string,
    signal?: AbortSignal,
): Promise<string | undefined> {
    const token = readServerToken(store, serverName, serverUrl);
    if (token === undefined) {
        return undefined;
    }
    if (!expiresSoon(token)) {
        return token.accessToken;
    }
    return await refreshStoredToken(store, serverName, token, serverUrl, signal);
}

/**
 * Exchanges the stored refresh token even when the access token still looks
 * valid, for a server that answered 401 anyway.
 */
export async function renewAccessToken(
    store: TokenStore,
    serverName: string,
    serverUrl: string,
    signal?: AbortSignal,
): Promise<string | undefined> {
    const token = readServerToken(store, serverName, serverUrl);
    if (token === undefined) {
        return undefined;
    }
    return await refreshStoredToken(store, serverName, token, serverUrl, signal);
}

/** A token is only usable for the server it was issued for. */
function readServerToken(
    store: TokenStore,
    serverName: string,
    serverUrl: string,
): StoredToken | undefined {
    const token = store.read(serverName);
    // The name can be given to another server later, which must not get this login.
    if (token?.serverUrl !== serverUrl) return undefined;
    return coversServer(token.resource, new URL(serverUrl)) ? token : undefined;
}

function expiresSoon(token: StoredToken): boolean {
    return token.expiresAt !== undefined
        && token.expiresAt <= Date.now() + 30_000;
}

async function refreshStoredToken(
    store: TokenStore,
    serverName: string,
    seen: StoredToken,
    serverUrl: string,
    signal?: AbortSignal,
): Promise<string | undefined> {
    try {
        return await store.withRefreshLock(serverName, async () => {
            const current = readServerToken(store, serverName, serverUrl);
            if (current === undefined) return undefined;
            // Another process refreshed or signed in while this one waited.
            if (current.accessToken !== seen.accessToken && !expiresSoon(current)) {
                return current.accessToken;
            }
            if (current.refreshToken === undefined) return undefined;
            const refreshed = await requestRefresh(current, current.refreshToken, signal);
            const stored = store.replace(serverName, current, refreshed);
            return stored?.serverUrl === serverUrl ? stored.accessToken : undefined;
        });
    } catch {
        return undefined;
    }
}

async function requestRefresh(
    token: StoredToken,
    refreshToken: string,
    signal?: AbortSignal,
): Promise<StoredToken> {
    const timeout = AbortSignal.timeout(REFRESH_TIMEOUT_MS);
    const refreshed = await exchangeToken(token.tokenEndpoint, {
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: token.clientId,
        resource: token.resource,
    }, token.clientId, token.resource,
    signal === undefined ? timeout : AbortSignal.any([signal, timeout]));
    return {
        ...refreshed,
        refreshToken: refreshed.refreshToken ?? refreshToken,
        ...(token.serverUrl === undefined ? {} : { serverUrl: token.serverUrl }),
        ...(token.revokeUrl === undefined ? {} : { revokeUrl: token.revokeUrl }),
    };
}

async function registerClient(
    endpoints: AuthorizationEndpoints,
    redirectUri: string,
    signal?: AbortSignal,
): Promise<string> {
    if (endpoints.registrationEndpoint === undefined) {
        throw new McpOAuthError(
            "server does not offer dynamic client registration; configure clientId",
        );
    }
    const response = await fetch(endpoints.registrationEndpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
            client_name: "vera-mcp",
            redirect_uris: [redirectUri],
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
            token_endpoint_auth_method: "none",
        }),
        signal: signal ?? null,
    });
    if (!response.ok) {
        throw new McpOAuthError(
            `client registration failed with HTTP ${response.status}`,
        );
    }
    const body = await response.json() as { client_id?: unknown };
    if (typeof body.client_id !== "string") {
        throw new McpOAuthError("client registration returned no client_id");
    }
    return body.client_id;
}

async function exchangeToken(
    tokenEndpoint: string,
    form: Record<string, string>,
    clientId: string,
    resource: string,
    signal?: AbortSignal,
): Promise<StoredToken> {
    assertSecureEndpoint("token", tokenEndpoint);
    const response = await fetch(tokenEndpoint, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(form).toString(),
        // Following a 307 would post the code or refresh token to another address.
        redirect: "error",
        signal: signal ?? null,
    });
    if (!response.ok) {
        const detail = await response.text().catch(() => "");
        throw new McpOAuthError(
            `token request failed with HTTP ${response.status}${detail.length === 0 ? "" : `: ${detail.slice(0, 500)}`}`,
        );
    }
    const body = await response.json() as {
        access_token?: unknown;
        refresh_token?: unknown;
        expires_in?: unknown;
    };
    if (typeof body.access_token !== "string") {
        throw new McpOAuthError("token response carried no access_token");
    }
    return {
        accessToken: body.access_token,
        ...(typeof body.refresh_token === "string"
            ? { refreshToken: body.refresh_token }
            : {}),
        ...(typeof body.expires_in === "number"
            ? { expiresAt: Date.now() + body.expires_in * 1000 }
            : {}),
        tokenEndpoint,
        clientId,
        resource,
    };
}

async function firstJson(
    urls: readonly string[],
    signal?: AbortSignal,
): Promise<unknown> {
    for (const url of urls) {
        try {
            const response = await fetch(url, { signal: signal ?? null });
            if (response.ok) {
                return await response.json();
            }
        } catch {
            continue;
        }
    }
    return undefined;
}

interface CallbackWaiter {
    readonly servers: readonly Server[];
    readonly redirectUri: string;
    readonly code: Promise<string>;
}

async function waitForCallback(
    serverName: string,
    expectedState: string,
    timeoutMs: number,
    configured?: string,
    signal?: AbortSignal,
): Promise<CallbackWaiter> {
    const callback = new URL(configured ?? "http://127.0.0.1:0/callback");
    const host = callback.hostname.startsWith("[") && callback.hostname.endsWith("]")
        ? callback.hostname.slice(1, -1)
        : callback.hostname;
    if (callback.protocol !== "http:" || !isLoopbackHostname(host)) {
        throw new McpOAuthError("redirectUri must be an http loopback URL");
    }
    const path = callback.pathname;
    let settle: (code: string) => void;
    let fail: (error: Error) => void;
    const code = new Promise<string>(
        (resolve, reject) => {
            settle = resolve;
            fail = reject;
        },
    );
    const servers: Server[] = [];
    const closeAll = (): void => {
        for (const server of servers) server.close();
    };
    const handler = (request: IncomingMessage, response: ServerResponse): void => {
        const url = new URL(request.url ?? "/", "http://127.0.0.1");
        if (url.pathname !== path) {
            response.writeHead(404).end();
            return;
        }
        // Any page can call this port, so a request without the state is not the login.
        if (url.searchParams.get("state") !== expectedState) {
            response.writeHead(400).end("This login link is out of date.");
            return;
        }
        const authCode = url.searchParams.get("code");
        const error = url.searchParams.get("error");
        const description = url.searchParams.get("error_description");
        if (authCode === null) {
            response.writeHead(400).end("Missing code.");
            // A request that reports nothing is not the provider's answer.
            if (error !== null || description !== null) {
                fail(new McpSignInRefused(refusalSentence(serverName, error, description)));
            }
            return;
        }
        response
            .writeHead(200, { "content-type": "text/plain" })
            .end("Login complete. You can close this tab.");
        settle(authCode);
    };
    const timer = setTimeout(() => {
        fail(new McpOAuthError("login timed out"));
        closeAll();
    }, timeoutMs);
    // Cancelling has to release the loopback port; otherwise the next attempt
    // cannot listen on a fixed redirectUri.
    const onAbort = (): void => {
        fail(new McpOAuthError("login cancelled"));
        closeAll();
    };
    if (signal?.aborted === true) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
    code.finally(() => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
    }).catch(() => {});

    if (configured === undefined) {
        const server = createServer(handler);
        servers.push(server);
        await new Promise<void>((resolve, reject) => {
            server.once("error", reject);
            server.listen(0, "127.0.0.1", () => {
                server.off("error", reject);
                resolve();
            });
        });
        const address = server.address();
        if (address === null || typeof address === "string") {
            closeAll();
            throw new McpOAuthError("loopback listener failed");
        }
        return {
            servers,
            redirectUri: `http://127.0.0.1:${address.port}/callback`,
            code,
        };
    }

    const port = Number(callback.port || "80");
    // "localhost" can resolve to either family, so listen on both.
    const hosts = host === "localhost" ? ["127.0.0.1", "::1"] : [host];
    const attempts = hosts.map((listenHost) => new Promise<Server | undefined>((resolve) => {
        const server = createServer(handler);
        server.once("error", () => resolve(undefined));
        server.listen(port, listenHost, () => resolve(server));
    }));
    for (const server of await Promise.all(attempts)) {
        if (server !== undefined) servers.push(server);
    }
    if (servers.length === 0) {
        closeAll();
        throw new McpOAuthError(`could not listen on ${configured}`);
    }
    return { servers, redirectUri: configured, code };
}

function assertSecureEndpoint(kind: string, endpoint: string): void {
    if (!isSecureCredentialUrl(endpoint)) {
        throw new McpOAuthError(`${kind} endpoint ${endpoint} must use https`);
    }
}

// The code and its verifier go to the discovered token endpoint, so a page on
// any other origin could collect a sign-in for someone else.
function assertOverrideOrigin(
    override: string,
    endpoints: AuthorizationEndpoints,
): void {
    const origin = new URL(override).origin;
    if (
        origin !== new URL(endpoints.authorizationEndpoint).origin
        || origin !== new URL(endpoints.tokenEndpoint).origin
    ) {
        throw new McpOAuthError(
            `authorizationEndpoint ${override} must share an origin with the server's authorization and token endpoints`,
        );
    }
}

// A revoke URL the server did not name could send the token somewhere else.
// A provider may serve revocation from its authorization server rather than
// the MCP server, so that origin counts too.
function assertSameOrigin(
    revokeUrl: string,
    allowed: readonly string[],
): void {
    let revoke: URL;
    try {
        revoke = new URL(revokeUrl);
    } catch {
        throw new McpOAuthError(`revokeUrl is not a valid URL: ${revokeUrl}`);
    }
    const origins = allowed.flatMap((value) => {
        try {
            return [new URL(value).origin];
        } catch {
            return [];
        }
    });
    if (!origins.includes(revoke.origin)) {
        throw new McpOAuthError(
            `revokeUrl ${revokeUrl} must share an origin with the server or its authorization server`,
        );
    }
}

// fetch reports only "fetch failed"; the cause names DNS, TLS or a refused
// connection, which is what tells a person what to fix.
export function describeFetchError(error: unknown): string {
    if (!(error instanceof Error)) return String(error);
    const cause = error.cause;
    if (cause instanceof Error) return `${error.message}: ${cause.message}`;
    return error.message;
}

export function openInBrowser(
    url: string,
    platform: NodeJS.Platform = process.platform,
    run: (argv: readonly string[]) => void = (argv) => {
        const child = spawn(argv[0]!, argv.slice(1), { stdio: "ignore", detached: true });
        child.on("error", () => {});
        child.unref();
    },
): void {
    if (platform === "win32") {
        // rundll32 receives the whole URL as one argument; explorer.exe and
        // cmd both split it at an unescaped `&`.
        try {
            run(["rundll32", "url.dll,FileProtocolHandler", url]);
        } catch {
            return;
        }
        return;
    }
    try {
        run(urlOpenerCommand(url, { platform }));
    } catch {
        // A missing platform opener must not interrupt sign-in.
    }
}

function randomToken(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    return base64Url(bytes);
}

async function pkceChallenge(verifier: string): Promise<string> {
    const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(verifier),
    );
    return base64Url(new Uint8Array(digest));
}

function base64Url(bytes: Uint8Array): string {
    return Buffer.from(bytes)
        .toString("base64")
        .replaceAll("+", "-")
        .replaceAll("/", "_")
        .replaceAll("=", "");
}
