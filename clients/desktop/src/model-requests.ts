import { isAbsolute } from "node:path";

import { connectHost, type HostConnection } from "../../../src/host/connection.ts";
import type {
    HostModelsResult,
    HostRequestFailure,
    ModelCheck,
    ModelOperationKind,
    ModelOperationResult,
} from "../../ui/src/protocol/bridge.ts";

type Fields = Record<string, unknown>;

const READ_TIMEOUT_MS = 10_000;
const REFRESH_TIMEOUT_MS = 30_000;
// A probe sends a live request to the provider; a slow provider can take minutes.
const PROBE_TIMEOUT_MS = 180_000;
const OPERATIONS: readonly ModelOperationKind[] = ["keep", "unkeep", "verify"];

const NOT_RUNNING: HostRequestFailure = { ok: false, reason: "The host is not running." };

export function workspaceArgument(value: unknown): string | undefined {
    return typeof value === "string" && isAbsolute(value) ? value : undefined;
}

export function operationArgument(value: unknown): ModelOperationKind | undefined {
    return OPERATIONS.find((operation) => operation === value);
}

export function sessionIdArgument(value: unknown): string | undefined {
    return typeof value === "string" && value.length > 0 && value.length <= 256
        && !value.includes("\0")
        ? value
        : undefined;
}

export async function readModels(
    socketPath: string | undefined,
    workspace: string | undefined,
    sessionId?: string,
): Promise<HostModelsResult> {
    if (socketPath === undefined) return NOT_RUNNING;
    return withHost(socketPath, "The host did not answer in time.", async (connection): Promise<HostModelsResult> => {
        await connection.send({ type: "model_settings", ...workspaceField(workspace), ...sessionField(sessionId) });
        const reply = record(await connection.receiveWithin(READ_TIMEOUT_MS, "The host did not answer in time."));
        return reply?.type === "model_settings" && isFields(reply.settings)
            ? { ok: true, settings: reply.settings }
            : { ok: false, reason: "The host did not list its models." };
    });
}

export async function refreshProvider(
    socketPath: string | undefined,
    provider: string,
    workspace: string | undefined,
): Promise<HostModelsResult> {
    if (socketPath === undefined) return NOT_RUNNING;
    return withHost(socketPath, "The provider did not answer in time.", async (connection): Promise<HostModelsResult> => {
        await connection.send({ type: "catalog_refresh", provider, ...workspaceField(workspace) });
        const reply = record(await connection.receiveWithin(REFRESH_TIMEOUT_MS, "The provider did not answer in time."));
        if (reply?.type === "catalog_refresh" && isFields(reply.settings)) return { ok: true, settings: reply.settings };
        // Hosts that predate the reason field send the failure without one.
        const reason = reply?.type === "catalog_refresh_failed" && typeof reply.reason === "string" && reply.reason !== ""
            ? reply.reason
            : "The provider could not be asked for its models.";
        return { ok: false, reason };
    });
}

export async function forgetProvider(
    socketPath: string | undefined,
    provider: string,
    workspace: string | undefined,
): Promise<HostModelsResult> {
    if (socketPath === undefined) return NOT_RUNNING;
    return withHost(socketPath, "The host could not remove that provider.", async (connection): Promise<HostModelsResult> => {
        await connection.send({ type: "provider_forget", provider, ...workspaceField(workspace) });
        const reply = record(await connection.receiveWithin(REFRESH_TIMEOUT_MS, "The host did not answer in time."));
        if (reply?.type !== "model_operation_complete") return { ok: false, reason: "This host cannot remove providers." };
        if (typeof reply.error === "string") return { ok: false, reason: reply.error };
        return { ok: true, settings: reply.settings ?? null };
    });
}

export async function setProviderEnabled(
    socketPath: string | undefined,
    provider: string,
    enabled: boolean,
    workspace: string | undefined,
): Promise<HostModelsResult> {
    if (socketPath === undefined) return NOT_RUNNING;
    return withHost(socketPath, "The host could not change that provider.", async (connection): Promise<HostModelsResult> => {
        await connection.send({ type: "provider_set_enabled", provider, enabled, ...workspaceField(workspace) });
        const reply = record(await connection.receiveWithin(REFRESH_TIMEOUT_MS, "The host did not answer in time."));
        if (reply?.type !== "model_operation_complete") return { ok: false, reason: "This host cannot change providers." };
        if (typeof reply.error === "string") return { ok: false, reason: reply.error };
        return {
            ok: true,
            settings: reply.settings ?? null,
            ...(typeof reply.warning === "string" ? { warning: reply.warning } : {}),
        };
    });
}

export async function setContextLimit(
    socketPath: string | undefined,
    tokens: number | null,
    workspace: string | undefined,
    sessionId?: string,
): Promise<HostModelsResult> {
    if (socketPath === undefined) return NOT_RUNNING;
    return withHost(socketPath, "The host could not change the context limit.", async (connection): Promise<HostModelsResult> => {
        await connection.send({ type: "override_settings_update", patch: { contextLimit: tokens }, ...workspaceField(workspace), ...sessionField(sessionId) });
        const reply = record(await connection.receiveWithin(READ_TIMEOUT_MS, "The host did not answer in time."));
        if (reply?.type === "override_settings_update" && isFields(reply.settings)) return { ok: true, settings: reply.settings };
        if (reply?.type === "override_settings_update_failed") {
            return { ok: false, reason: reply.reason === "invalid" ? "The host could not save that context limit." : "This host cannot change the context limit." };
        }
        return { ok: false, reason: "This host cannot change the context limit." };
    });
}

export async function operateModel(
    socketPath: string | undefined,
    operation: ModelOperationKind,
    provider: string,
    model: string,
    workspace: string | undefined,
): Promise<ModelOperationResult> {
    if (socketPath === undefined) return NOT_RUNNING;
    const silence = operation === "verify" ? PROBE_TIMEOUT_MS : READ_TIMEOUT_MS;
    return withHost(socketPath, "The host could not change that model.", async (connection): Promise<ModelOperationResult> => {
        await connection.send({ type: "model_operation", operation, models: [{ provider, model }], ...workspaceField(workspace) });
        const results: ModelCheck[] = [];
        while (true) {
            const reply = record(await connection.receiveWithin(silence, "The host did not answer in time."));
            if (reply?.type === "model_operation_step") continue;
            if (reply?.type === "model_operation_result") {
                const check = parseCheck(reply.result);
                if (check !== undefined) results.push(check);
                continue;
            }
            if (reply?.type !== "model_operation_complete") return { ok: false, reason: "This host cannot change models." };
            if (typeof reply.error === "string") return { ok: false, reason: reply.error };
            return { ok: true, results, ...(isFields(reply.settings) ? { settings: reply.settings } : {}) };
        }
    });
}

async function withHost<T>(
    socketPath: string,
    failure: string,
    run: (connection: HostConnection) => Promise<T>,
): Promise<T | HostRequestFailure> {
    let connection: HostConnection | undefined;
    try {
        connection = await connectHost({ socketPath });
        return await run(connection);
    } catch (error) {
        return { ok: false, reason: error instanceof Error && error.message.length > 0 ? error.message : failure };
    } finally {
        connection?.close();
    }
}

function parseCheck(value: unknown): ModelCheck | undefined {
    const fields = record(value);
    if (fields === undefined) return undefined;
    const { provider, model, status, reason } = fields;
    if (typeof provider !== "string" || typeof model !== "string") return undefined;
    if (status !== "passed" && status !== "failed") return undefined;
    return { provider, model, status, ...(typeof reason === "string" ? { reason } : {}) };
}

function workspaceField(workspace: string | undefined): { workspace?: string } {
    return workspace === undefined ? {} : { workspace };
}

function sessionField(sessionId: string | undefined): { sessionId?: string } {
    return sessionId === undefined ? {} : { sessionId };
}

function record(value: unknown): Fields | undefined {
    return isFields(value) ? value : undefined;
}

function isFields(value: unknown): value is Fields {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
