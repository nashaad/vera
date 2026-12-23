import { McpServerClient, type McpToolDefinition, type McpToolResult } from "./client.ts";
import { parseMcpConfig, type McpServerConfig } from "./config.ts";
import { freshAccessToken, loginServer, renewAccessToken, TokenStore } from "./oauth.ts";

const CONNECT_TIMEOUT_MS = 3_500;

interface VeraExtensionApiShape {
    readonly config: unknown;
    readonly storage: { readonly profile: string; readonly machine: string };
    readonly tools: {
        register(spec: Record<string, unknown>): void;
    };
    readonly commands: {
        register(spec: Record<string, unknown>): void;
    };
    onDispose(dispose: () => void | Promise<void>): void;
}

export async function activate(vera: VeraExtensionApiShape): Promise<void> {
    const servers = parseMcpConfig(vera.config);
    if (servers.length === 0) {
        return;
    }
    const owned = new Set<McpServerClient>();
    const activation = new AbortController();
    let disposed = false;
    vera.onDispose(async () => {
        disposed = true;
        activation.abort();
        await Promise.all([...owned].map((client) => client.close()));
    });
    const store = new TokenStore(vera.storage.machine);
    const oauthServers = servers.filter(
        (server) => server.kind === "http" && server.auth === "oauth",
    );
    if (oauthServers.length > 0) {
        registerLoginCommand(vera, oauthServers, store);
    }

    const clients = await Promise.all(servers.map(async (config) => {
        const authorized = await withStoredToken(config, store, activation.signal);
        if (disposed) return undefined;
        if (authorized === undefined) {
            console.error(
                `[vera.mcp] server ${config.name} ${signInProblem(config.name, store)}; `
                + `sign in from its plugin page or run /mcp-login ${config.name}`,
            );
            return undefined;
        }
        const client = new McpServerClient(authorized, {
            ...(config.kind === "http" && config.auth === "oauth"
                ? {
                    refreshHeaders: async () => {
                        const token = await renewAccessToken(store, config.name, config.url);
                        return token === undefined
                            ? undefined
                            : {
                                ...config.headers,
                                authorization: `Bearer ${token}`,
                            };
                    },
                }
                : {}),
        });
        owned.add(client);
        try {
            await withTimeout(
                client.connect(activation.signal),
                CONNECT_TIMEOUT_MS,
                `mcp server ${config.name} did not finish initializing`,
            );
            if (disposed) {
                await client.close();
                return undefined;
            }
            return client;
        } catch (error) {
            await client.close();
            if (disposed) return undefined;
            console.error(
                `[vera.mcp] skipping server ${config.name}: ${message(error)}`,
            );
            return undefined;
        }
    }));
    const connected = clients.filter(
        (client): client is McpServerClient => client !== undefined,
    );
    if (connected.length === 0) {
        return;
    }

    const promptOwners = new Map<string, string>();
    for (const client of connected) {
        registerTools(vera, client);
        registerPrompts(vera, client, promptOwners);
    }
    registerResourceTool(vera, connected);
}

async function withStoredToken(
    config: McpServerConfig,
    store: TokenStore,
    signal: AbortSignal,
): Promise<McpServerConfig | undefined> {
    if (config.kind !== "http" || config.auth !== "oauth") {
        return config;
    }
    const accessToken = await freshAccessToken(store, config.name, config.url, signal);
    if (accessToken === undefined) {
        return undefined;
    }
    return {
        ...config,
        headers: { ...config.headers, authorization: `Bearer ${accessToken}` },
    };
}

function signInProblem(server: string, store: TokenStore): string {
    const stored = store.read(server);
    if (stored === undefined) return "has no login yet";
    if (stored.serverUrl === undefined) {
        return "has a saved sign-in from an earlier version that names no server, sign in again";
    }
    return "has no usable login, sign in again";
}

function registerLoginCommand(
    vera: VeraExtensionApiShape,
    oauthServers: readonly McpServerConfig[],
    store: TokenStore,
): void {
    const byName = new Map(oauthServers.map((server) => [server.name, server]));
    const names = [...byName.keys()].join(", ");
    vera.commands.register({
        name: "mcp-login",
        description: `Log in to an OAuth MCP server (${names}).`,
        usage: "/mcp-login <server>",
        // The browser flow can take minutes; the command answers when it ends.
        timeoutMs: 120_000,
        async run(request: { argumentsText: string; signal: AbortSignal }) {
            const name = request.argumentsText.trim();
            const server = byName.get(name);
            if (server === undefined || server.kind !== "http") {
                return {
                    kind: "text",
                    text: name.length === 0
                        ? `OAuth MCP servers: ${names}. Usage: /mcp-login <server>`
                        : `No OAuth MCP server named ${name}. Configured: ${names}`,
                };
            }
            try {
                await loginServer({
                    serverName: server.name,
                    serverUrl: server.url,
                    store,
                    signal: request.signal,
                    ...(server.clientId === undefined
                        ? {}
                        : { clientId: server.clientId }),
                    ...(server.authorizationEndpoint === undefined
                        ? {}
                        : { authorizationEndpoint: server.authorizationEndpoint }),
                    ...(server.userScope === undefined
                        ? {}
                        : { userScope: server.userScope }),
                    ...(server.redirectUri === undefined
                        ? {}
                        : { redirectUri: server.redirectUri }),
                    ...(server.revokeUrl === undefined
                        ? {}
                        : { revokeUrl: server.revokeUrl }),
                });
            } catch (error) {
                return {
                    kind: "notice",
                    level: "error",
                    text: `Sign-in for ${server.name} failed: ${message(error)}`,
                };
            }
            return {
                kind: "notice",
                level: "info",
                text: `Signed in to ${server.name}. Reconnecting the host to load its tools.`,
            };
        },
    });
}

function registerTools(
    vera: VeraExtensionApiShape,
    client: McpServerClient,
): void {
    const offered = client.config.readOnly === true
        ? client.tools.filter((tool) => tool.readOnly)
        : client.tools;
    if (client.config.readOnly === true && offered.length === 0) {
        console.error(
            `[vera.mcp] server ${client.name} marks no tool read-only; `
            + "readOnly leaves it with none",
        );
    }
    const toolsByName = new Map(offered.map((tool) => [tool.name, tool]));
    for (const bridged of bridgedToolNames(
        client.name,
        offered.map((tool) => tool.name),
    )) {
        const tool = toolsByName.get(bridged.remote);
        if (tool === undefined) continue;
        if (bridged.collidedWith !== undefined) {
            console.error(
                `[vera.mcp] server ${client.name} has tools that bridge to `
                + `${bridged.collisionName}: ${bridged.collidedWith} and `
                + `${bridged.remote}; ${bridged.remote} is offered as ${bridged.name}`,
            );
        }
        try {
            registerTool(vera, client, tool, bridged.name);
        } catch (error) {
            console.error(
                `[vera.mcp] server ${client.name}: tool ${tool.name} was skipped: `
                + message(error),
            );
        }
    }
}

function registerTool(
    vera: VeraExtensionApiShape,
    client: McpServerClient,
    tool: McpToolDefinition,
    name: string,
): void {
    vera.tools.register({
        name,
        description: tool.description.length > 0
            ? `${tool.description} (MCP server: ${client.name})`
            : `MCP tool ${tool.name} on server ${client.name}.`,
        inputSchema: tool.inputSchema,
        parallel: tool.readOnly,
        // Reads and writes answer to separate operations, so a rule can let
        // reads run and still review a post.
        permissionOperation: tool.readOnly
            ? `mcp.${client.name}`
            : `mcp.${client.name}.write`,
        async run(request: {
            input: Readonly<Record<string, unknown>>;
            signal: AbortSignal;
        }) {
            let result: McpToolResult;
            try {
                result = await client.callTool(
                    tool.name,
                    request.input,
                    request.signal,
                );
            } catch (error) {
                throw signInError(client, error);
            }
            return {
                output: result.text.length > 0
                    ? result.text
                    : "(empty result)",
                ...(result.isError ? { isError: true } : {}),
            };
        },
    });
}

// A rejected OAuth token reads as a plain 401 otherwise, which tells the
// person nothing about what to do next.
function signInError(client: McpServerClient, error: unknown): unknown {
    if (
        client.config.kind !== "http"
        || client.config.auth !== "oauth"
        || !(error instanceof Error)
        || !/HTTP 40[13]/.test(error.message)
    ) {
        return error;
    }
    return new Error(
        `Sign-in for ${client.name} is no longer valid; `
        + `sign in again from the plugin page or run /mcp-login ${client.name}.`,
    );
}

function registerPrompts(
    vera: VeraExtensionApiShape,
    client: McpServerClient,
    owners: Map<string, string>,
): void {
    for (const prompt of client.prompts) {
        const argumentNames = prompt.arguments.map((argument) =>
            argument.required ? `<${argument.name}>` : `[${argument.name}]`);
        const commandName = bridgedCommandName(client.name, prompt.name);
        try {
            vera.commands.register({
                name: commandName,
                description: prompt.description.length > 0
                    ? prompt.description
                    : `MCP prompt ${prompt.name} on server ${client.name}`,
                usage: [`/${commandName}`, ...argumentNames].join(" "),
                async run(request: { argumentsText: string; signal: AbortSignal }) {
                    const args = promptArguments(
                        prompt.arguments.map((argument) => argument.name),
                        request.argumentsText,
                    );
                    const text = await client.getPrompt(
                        prompt.name,
                        args,
                        request.signal,
                    );
                    return {
                        kind: "text",
                        text: text.length > 0 ? text : "(empty prompt)",
                    };
                },
            });
            owners.set(commandName, client.name);
        } catch (error) {
            const earlier = owners.get(commandName);
            console.error(
                `[vera.mcp] server ${client.name}: prompt ${prompt.name} was skipped: `
                    + message(error)
                    + (earlier === undefined
                        ? ""
                        : ` (server ${earlier} already bridges ${commandName})`),
            );
        }
    }
}

function registerResourceTool(
    vera: VeraExtensionApiShape,
    clients: readonly McpServerClient[],
): void {
    const byName = new Map(clients.map((client) => [client.name, client]));
    vera.tools.register({
        name: "mcp_resource",
        description:
            "Read a resource from a connected MCP server by URI. Servers: "
            + clients.map((client) => client.name).join(", ") + ".",
        inputSchema: {
            type: "object",
            properties: {
                server: {
                    type: "string",
                    description: "Name of the configured MCP server.",
                },
                uri: {
                    type: "string",
                    description: "Resource URI as the server exposes it.",
                },
            },
            required: ["server", "uri"],
            additionalProperties: false,
        },
        parallel: true,
        permissionOperation: "mcp.resource",
        async run(request: {
            input: Readonly<Record<string, unknown>>;
            signal: AbortSignal;
        }) {
            const server = request.input.server;
            const uri = request.input.uri;
            if (typeof server !== "string" || typeof uri !== "string") {
                throw new Error("mcp_resource requires server and uri strings");
            }
            const client = byName.get(server);
            if (client === undefined) {
                throw new Error(
                    `No connected MCP server named ${server}. Connected: `
                    + [...byName.keys()].join(", "),
                );
            }
            const text = await client.readResource(uri, request.signal);
            return { output: text.length > 0 ? text : "(empty resource)" };
        },
    });
}

export function bridgedName(server: string, remoteName: string): string {
    const safe = remoteName.toLowerCase().replaceAll(/[^a-z0-9_]+/g, "_");
    return `mcp_${server.replaceAll("-", "_")}_${safe}`.slice(0, 64);
}

export interface BridgedToolName {
    readonly remote: string;
    readonly name: string;
    readonly collisionName?: string;
    readonly collidedWith?: string;
}

// Names stay inside the registry's alphabet, so a remote name never fails
// registration; two remote names that bridge alike get a numeric suffix.
export function bridgedToolNames(
    server: string,
    remoteNames: readonly string[],
): readonly BridgedToolName[] {
    const owners = new Map<string, string>();
    return remoteNames.map((remote) => {
        const base = bridgedName(server, remote);
        const collidedWith = owners.get(base);
        let name = base;
        for (let suffix = 2; owners.has(name); suffix += 1) {
            const tail = `_${suffix}`;
            name = `${base.slice(0, 64 - tail.length)}${tail}`;
        }
        owners.set(name, remote);
        return collidedWith === undefined
            ? { remote, name }
            : { remote, name, collisionName: base, collidedWith };
    });
}

export function bridgedCommandName(server: string, remoteName: string): string {
    const safe = remoteName.toLowerCase().replaceAll(/[^a-z0-9-]+/g, "-");
    return `mcp-${server.replaceAll("_", "-")}-${safe}`.slice(0, 64);
}

export function promptArguments(
    names: readonly string[],
    argumentsText: string,
): Readonly<Record<string, string>> {
    const text = argumentsText.trim();
    if (names.length === 0 || text.length === 0) {
        return {};
    }
    const words = text.split(/\s+/);
    const args: Record<string, string> = {};
    for (const [index, name] of names.entries()) {
        if (index >= words.length) {
            break;
        }
        args[name] = index === names.length - 1
            ? words.slice(index).join(" ")
            : words[index]!;
    }
    return args;
}

function withTimeout<T>(
    work: Promise<T>,
    timeoutMs: number,
    label: string,
): Promise<T> {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(label)), timeoutMs);
        work.then(
            (value) => {
                clearTimeout(timer);
                resolve(value);
            },
            (error) => {
                clearTimeout(timer);
                reject(error);
            },
        );
    });
}

function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
