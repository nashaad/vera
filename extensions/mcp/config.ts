const SERVER_NAME_PATTERN = /^[a-z0-9_-]{1,32}$/;

export interface StdioServerConfig {
    readonly kind: "stdio";
    readonly name: string;
    readonly command: readonly string[];
    readonly env: Readonly<Record<string, string>>;
    readonly cwd?: string;
    /** Keeps only tools the server marks read-only. */
    readonly readOnly?: boolean;
}

export interface HttpServerConfig {
    readonly kind: "http";
    readonly name: string;
    readonly url: string;
    readonly headers: Readonly<Record<string, string>>;
    /** Keeps only tools the server marks read-only. */
    readonly readOnly?: boolean;
    /** Where a sign-out may revoke the token, when the server offers one. */
    readonly revokeUrl?: string;
    readonly auth?: "oauth";
    readonly clientId?: string;
    readonly authorizationEndpoint?: string;
    readonly userScope?: readonly string[];
    readonly redirectUri?: string;
}

export type McpServerConfig = StdioServerConfig | HttpServerConfig;

export class McpConfigError extends Error {}

export function parseMcpConfig(value: unknown): readonly McpServerConfig[] {
    if (value === null || value === undefined) {
        return [];
    }
    if (!isPlainObject(value)) {
        throw new McpConfigError("mcp config must be an object");
    }
    const servers = value.servers;
    if (servers === undefined) {
        return [];
    }
    if (!isPlainObject(servers)) {
        throw new McpConfigError("mcp config `servers` must be an object");
    }
    const parsed: McpServerConfig[] = [];
    for (const [name, entry] of Object.entries(servers)) {
        if (!SERVER_NAME_PATTERN.test(name)) {
            throw new McpConfigError(
                `mcp server name ${JSON.stringify(name)} must match ${SERVER_NAME_PATTERN}`,
            );
        }
        const server = parseServer(name, entry);
        if (server !== undefined) {
            parsed.push(server);
        }
    }
    return parsed;
}

function parseServer(
    name: string,
    value: unknown,
): McpServerConfig | undefined {
    if (!isPlainObject(value)) {
        throw new McpConfigError(`mcp server ${name} must be an object`);
    }
    if (value.enabled === false) {
        return undefined;
    }
    if (value.enabled !== undefined && value.enabled !== true) {
        throw new McpConfigError(`mcp server ${name}: enabled must be a boolean`);
    }
    if (value.readOnly !== undefined && typeof value.readOnly !== "boolean") {
        throw new McpConfigError(`mcp server ${name}: readOnly must be a boolean`);
    }
    const hasCommand = value.command !== undefined;
    const hasUrl = value.url !== undefined;
    if (hasCommand === hasUrl) {
        throw new McpConfigError(
            `mcp server ${name} must declare exactly one of command or url`,
        );
    }
    if (hasCommand) {
        if (
            !Array.isArray(value.command)
            || value.command.length === 0
            || !value.command.every((part) =>
                typeof part === "string" && part.length > 0)
        ) {
            throw new McpConfigError(
                `mcp server ${name}: command must be a non-empty string array`,
            );
        }
        if (value.cwd !== undefined && typeof value.cwd !== "string") {
            throw new McpConfigError(`mcp server ${name}: cwd must be a string`);
        }
        return {
            kind: "stdio",
            name,
            command: value.command,
            env: stringRecord(name, "env", value.env),
            ...(value.cwd === undefined ? {} : { cwd: value.cwd }),
            ...(value.readOnly === true ? { readOnly: true } : {}),
        };
    }
    if (typeof value.url !== "string" || !/^https?:\/\//.test(value.url)) {
        throw new McpConfigError(
            `mcp server ${name}: url must be an http(s) URL`,
        );
    }
    if (value.auth !== undefined && value.auth !== "oauth") {
        throw new McpConfigError(
            `mcp server ${name}: auth must be "oauth" when present`,
        );
    }
    if (value.clientId !== undefined && typeof value.clientId !== "string") {
        throw new McpConfigError(`mcp server ${name}: clientId must be a string`);
    }
    const revokeUrl = value.revokeUrl;
    if (revokeUrl !== undefined) {
        if (typeof revokeUrl !== "string") {
            throw new McpConfigError(`mcp server ${name}: revokeUrl must be a string`);
        }
        let revocation: URL;
        try {
            revocation = new URL(revokeUrl);
        } catch {
            throw new McpConfigError(`mcp server ${name}: revokeUrl is not a valid URL`);
        }
        if (revocation.protocol !== "http:" && revocation.protocol !== "https:") {
            throw new McpConfigError(`mcp server ${name}: revokeUrl must use http or https`);
        }
        if (revocation.protocol === "http:" && !isLoopback(revocation.hostname)) {
            throw new McpConfigError(`mcp server ${name}: revokeUrl http must be loopback`);
        }
    }
    const auth = value.auth === "oauth";
    if (!auth && ["clientId", "authorizationEndpoint", "userScope", "redirectUri"]
        .some((field) => value[field] !== undefined)) {
        throw new McpConfigError(
            `mcp server ${name}: OAuth fields require auth: "oauth"`,
        );
    }
    const authorizationEndpoint = value.authorizationEndpoint;
    if (authorizationEndpoint !== undefined) {
        if (typeof authorizationEndpoint !== "string") {
            throw new McpConfigError(`mcp server ${name}: authorizationEndpoint must be a string`);
        }
        let endpoint: URL;
        try {
            endpoint = new URL(authorizationEndpoint);
        } catch {
            throw new McpConfigError(`mcp server ${name}: authorizationEndpoint is not a valid URL`);
        }
        if (endpoint.protocol !== "http:" && endpoint.protocol !== "https:") {
            throw new McpConfigError(`mcp server ${name}: authorizationEndpoint must use http or https`);
        }
        if (endpoint.protocol === "http:" && !isLoopback(endpoint.hostname)) {
            throw new McpConfigError(`mcp server ${name}: authorizationEndpoint http must be loopback`);
        }
    }
    const userScope = value.userScope;
    if (userScope !== undefined) {
        if (!Array.isArray(userScope) || userScope.length === 0
            || !userScope.every((scope) => typeof scope === "string" && scope.length > 0)) {
            throw new McpConfigError(`mcp server ${name}: userScope must be a non-empty string array`);
        }
    }
    const redirectUri = value.redirectUri;
    if (redirectUri !== undefined) {
        if (typeof redirectUri !== "string") {
            throw new McpConfigError(`mcp server ${name}: redirectUri must be a string`);
        }
        let redirect: URL;
        try {
            redirect = new URL(redirectUri);
        } catch {
            throw new McpConfigError(`mcp server ${name}: redirectUri is not a valid URL`);
        }
        if (redirect.protocol !== "http:" || !isLoopback(redirect.hostname)) {
            throw new McpConfigError(`mcp server ${name}: redirectUri must be http on a loopback host`);
        }
    }
    return {
        kind: "http",
        name,
        url: value.url,
        headers: stringRecord(name, "headers", value.headers),
        ...(value.readOnly === true ? { readOnly: true } : {}),
        ...(typeof revokeUrl === "string" ? { revokeUrl } : {}),
        ...(auth ? { auth: "oauth" as const } : {}),
        ...(typeof value.clientId === "string"
            ? { clientId: value.clientId }
            : {}),
        ...(typeof authorizationEndpoint === "string"
            ? { authorizationEndpoint }
            : {}),
        ...(Array.isArray(userScope)
            ? { userScope: userScope as readonly string[] }
            : {}),
        ...(typeof redirectUri === "string" ? { redirectUri } : {}),
    };
}

function isLoopback(hostname: string): boolean {
    const host = hostname.startsWith("[") && hostname.endsWith("]")
        ? hostname.slice(1, -1)
        : hostname;
    return host === "localhost" || host === "::1" || /^127\./.test(host);
}

function stringRecord(
    server: string,
    field: string,
    value: unknown,
): Readonly<Record<string, string>> {
    if (value === undefined) {
        return {};
    }
    if (
        !isPlainObject(value)
        || !Object.values(value).every((entry) => typeof entry === "string")
    ) {
        throw new McpConfigError(
            `mcp server ${server}: ${field} must map strings to strings`,
        );
    }
    return value as Record<string, string>;
}

function isPlainObject(
    value: unknown,
): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
