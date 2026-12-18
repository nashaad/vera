import { spawn, type ChildProcess } from "node:child_process";
import { backgroundWindowsSpawnOptions } from "../../src/windows-background-spawn.ts";
import { windowsScriptArgv, windowsScriptSpawnOptions } from "../../src/windows-script.ts";

export interface JsonRpcError {
    readonly code: number;
    readonly message: string;
}

export class McpRpcError extends Error {
    readonly code: number;

    constructor(error: JsonRpcError) {
        super(error.message);
        this.name = "McpRpcError";
        this.code = error.code;
    }
}

export const METHOD_NOT_FOUND = -32601;

export interface McpTransport {
    request(
        method: string,
        params: unknown,
        signal?: AbortSignal,
    ): Promise<unknown>;
    notify(method: string, params?: unknown, signal?: AbortSignal): Promise<void>;
    close(): Promise<void>;
    readonly alive: boolean;
}

interface PendingRequest {
    resolve(value: unknown): void;
    reject(error: Error): void;
}

export function stdioSpawnOptions(
    env: Readonly<Record<string, string>>,
    cwd: string | undefined,
    platform: NodeJS.Platform = process.platform,
) {
    return {
        cwd,
        env: { ...process.env, ...env },
        stdio: ["pipe", "pipe", "ignore"] as ["pipe", "pipe", "ignore"],
        ...backgroundWindowsSpawnOptions(platform),
    };
}

export function stdioCommand(
    command: readonly string[],
    env: NodeJS.ProcessEnv,
    platform: NodeJS.Platform = process.platform,
    cwd?: string,
    exists?: (path: string) => boolean,
): readonly string[] {
    if (platform === "win32" && /\.(cmd|bat)$/i.test(command[0]!)) {
        return windowsScriptArgv(command[0]!, command.slice(1), { platform, env, cwd, exists });
    }
    return command;
}

export function startStdioTransport(
    command: readonly string[],
    env: Readonly<Record<string, string>>,
    cwd: string | undefined,
): McpTransport {
    const options = stdioSpawnOptions(env, cwd);
    const argv = stdioCommand(command, options.env, process.platform, cwd);
    const child: ChildProcess = spawn(argv[0]!, argv.slice(1), { ...options, ...windowsScriptSpawnOptions(argv) });
    const pending = new Map<number, PendingRequest>();
    let nextId = 1;
    let alive = true;
    let buffer = "";
    const exited = new Promise<void>((resolve) => child.once("close", () => resolve()));

    const fail = (reason: string) => {
        if (!alive) return;
        alive = false;
        for (const request of pending.values()) {
            request.reject(new Error(reason));
        }
        pending.clear();
        child.kill();
    };

    child.on("error", (error) => fail(`mcp server failed to start: ${error.message}`));
    child.on("exit", () => fail("mcp server exited"));
    child.stdout!.setEncoding("utf8");
    child.stdout!.on("data", (chunk: string) => {
        buffer += chunk;
        let newline = buffer.indexOf("\n");
        while (newline >= 0) {
            const line = buffer.slice(0, newline).trim();
            buffer = buffer.slice(newline + 1);
            if (line.length > 0) {
                dispatch(line, pending);
            }
            newline = buffer.indexOf("\n");
        }
    });

    const send = (message: Record<string, unknown>): Promise<void> =>
        new Promise((resolve, reject) => {
            if (!alive) {
                reject(new Error("mcp server is not running"));
                return;
            }
            child.stdin!.write(`${JSON.stringify(message)}\n`, (error) =>
                error ? reject(error) : resolve());
        });

    return {
        get alive() {
            return alive;
        },
        request(method, params, signal) {
            const id = nextId++;
            return new Promise<unknown>((resolve, reject) => {
                if (signal?.aborted) {
                    reject(abortError());
                    return;
                }
                const onAbort = () => {
                    pending.delete(id);
                    void send({
                        jsonrpc: "2.0",
                        method: "notifications/cancelled",
                        params: { requestId: id },
                    }).catch(() => {});
                    reject(abortError());
                };
                signal?.addEventListener("abort", onAbort, { once: true });
                pending.set(id, {
                    resolve: (value) => {
                        signal?.removeEventListener("abort", onAbort);
                        resolve(value);
                    },
                    reject: (error) => {
                        signal?.removeEventListener("abort", onAbort);
                        reject(error);
                    },
                });
                void send({ jsonrpc: "2.0", id, method, params }).catch(
                    (error) => {
                        pending.delete(id);
                        signal?.removeEventListener("abort", onAbort);
                        reject(error);
                    },
                );
            });
        },
        notify(method, params) {
            return send({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) });
        },
        close() {
            fail("mcp connection closed");
            const timer = setTimeout(() => {
                if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
            }, 1_000);
            return exited.finally(() => clearTimeout(timer));
        },
    };
}

function dispatch(line: string, pending: Map<number, PendingRequest>): void {
    let message: unknown;
    try {
        message = JSON.parse(line);
    } catch {
        return;
    }
    if (typeof message !== "object" || message === null) {
        return;
    }
    const { id, result, error } = message as {
        id?: unknown;
        result?: unknown;
        error?: unknown;
    };
    if (typeof id !== "number") {
        return;
    }
    const request = pending.get(id);
    if (request === undefined) {
        return;
    }
    pending.delete(id);
    if (isJsonRpcError(error)) {
        request.reject(new McpRpcError(error));
    } else {
        request.resolve(result);
    }
}

export type HttpHeaders = Readonly<Record<string, string>>;

export function startHttpTransport(
    url: string,
    headers: HttpHeaders | (() => HttpHeaders),
    onUnauthorized?: (signal?: AbortSignal) => Promise<boolean>,
): McpTransport {
    let nextId = 1;
    let alive = true;
    let sessionId: string | undefined;
    // A getter lets a refreshed token apply to the next request without a
    // new transport, which keeps the MCP session id.
    const currentHeaders = typeof headers === "function" ? headers : () => headers;

    const post = async (
        body: Record<string, unknown>,
        signal?: AbortSignal,
    ): Promise<unknown> => {
        if (!alive) {
            throw new Error("mcp connection closed");
        }
        const send = (): Promise<Response> =>
            fetch(url, {
                method: "POST",
                headers: {
                    ...currentHeaders(),
                    "content-type": "application/json",
                    accept: "application/json, text/event-stream",
                    ...(sessionId === undefined
                        ? {}
                        : { "mcp-session-id": sessionId }),
                },
                body: JSON.stringify(body),
                signal: signal ?? null,
            });
        let response = await send();
        // A token can expire while the host stays up; refresh once and retry.
        if (response.status === 401 && onUnauthorized !== undefined) {
            if (await onUnauthorized(signal)) {
                response = await send();
            }
        }
        sessionId = response.headers.get("mcp-session-id") ?? sessionId;
        if (response.status === 202) {
            return undefined;
        }
        if (!response.ok) {
            throw new Error(`mcp server answered HTTP ${response.status}`);
        }
        const contentType = response.headers.get("content-type") ?? "";
        if (contentType.includes("text/event-stream")) {
            return await readSseResponse(response, body.id as number);
        }
        const message = await response.json() as {
            result?: unknown;
            error?: unknown;
        };
        if (isJsonRpcError(message.error)) {
            throw new McpRpcError(message.error);
        }
        return message.result;
    };

    return {
        get alive() {
            return alive;
        },
        request(method, params, signal) {
            return post({ jsonrpc: "2.0", id: nextId++, method, params }, signal);
        },
        async notify(method, params, signal) {
            await post({
                jsonrpc: "2.0",
                method,
                ...(params === undefined ? {} : { params }),
            }, signal);
        },
        async close() {
            alive = false;
        },
    };
}

async function readSseResponse(
    response: Response,
    id: number,
): Promise<unknown> {
    const text = await response.text();
    for (const block of text.split("\n\n")) {
        const data = block
            .split("\n")
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trim())
            .join("\n");
        if (data.length === 0) {
            continue;
        }
        let message: { id?: unknown; result?: unknown; error?: unknown };
        try {
            message = JSON.parse(data);
        } catch {
            continue;
        }
        if (message.id !== id) {
            continue;
        }
        if (isJsonRpcError(message.error)) {
            throw new McpRpcError(message.error);
        }
        return message.result;
    }
    throw new Error("mcp server SSE response did not answer the request");
}

function isJsonRpcError(value: unknown): value is JsonRpcError {
    return typeof value === "object"
        && value !== null
        && typeof (value as JsonRpcError).code === "number"
        && typeof (value as JsonRpcError).message === "string";
}

function abortError(): Error {
    const error = new Error("mcp request aborted");
    error.name = "AbortError";
    return error;
}
