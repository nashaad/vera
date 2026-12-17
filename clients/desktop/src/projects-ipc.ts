import { ipcMain, type WebContents } from "electron";

import type { JsonValue } from "../../../src/sdk/json.ts";
import { connectHost } from "../../../src/host/connection.ts";
import { requestExtensionThroughHost } from "../../../src/host/extension-request-client.ts";
import { CHANNELS } from "./channels.ts";
import { PROJECTS_EXTENSION_ID, type ProjectsResult, type StartProjectCoordinatorResult } from "../../ui/src/protocol/projects.ts";
import { PROJECTS_OFF_MESSAGE } from "../../../src/extensions/included-state.ts";

const MAX_REQUEST_BYTES = 64 * 1024;
// JSON escaping can triple a description near the 65,536-byte cap, so this request gets its own bound.
const MAX_DESCRIPTION_REQUEST_BYTES = 512 * 1024;
const MAX_REPLY_BYTES = 4 * 1024 * 1024;
const MAX_COORDINATOR_REPLY_BYTES = 64 * 1024;
const PROJECT_ID = /^[A-Za-z0-9_-]{1,128}$/;
const NAMES = [
    "list",
    "get",
    "create",
    "update",
    "delete",
    "add-folder",
    "remove-folder",
    "owned-sessions",
    "for-session",
    "remove-session",
    "get-description",
    "set-description",
    "list-roots",
    "list-files",
    "mark-thread-read",
    "set-thread-resolved",
] as const;
const NOT_THE_WINDOW = "That window cannot access projects.";
const NOT_RUNNING = "The host is not running. Restart Vera and try again.";
const INVALID = "Invalid project request.";
const INVALID_COORDINATOR = "Invalid project coordinator request.";
const TOO_LARGE = "The project reply is too large.";
const NO_ANSWER = "The host did not answer the project request.";
const NO_ANSWER_IN_TIME = "The host did not answer in time.";
const COORDINATOR_FAILED = "The coordinator could not be started.";
const COORDINATOR_TIMEOUT_MS = 20_000;
const OVERSIZED_LINE_MESSAGE = /^host connection line exceeds maximum size/;

function plain(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

function bounded(value: unknown, limit: number): boolean {
    try {
        const text = JSON.stringify(value);
        return typeof text === "string" && text.length <= limit && new TextEncoder().encode(text).byteLength <= limit;
    } catch {
        return false;
    }
}

// The host accepts `ask` in `update`, so the desktop IPC admits only a rename here.
function isProjectUpdatePayload(payload: Record<string, unknown>): boolean {
    return Object.keys(payload).length === 2
        && Object.hasOwn(payload, "id")
        && Object.hasOwn(payload, "title")
        && typeof payload.id === "string"
        && typeof payload.title === "string";
}

function isProjectDeletePayload(payload: Record<string, unknown>): boolean {
    return Object.keys(payload).length === 1 && typeof payload.id === "string" && PROJECT_ID.test(payload.id);
}

export function isProjectRequest(name: unknown, payload: unknown): payload is Record<string, unknown> {
    if (typeof name !== "string" || !(NAMES as readonly string[]).includes(name)) return false;
    if (!plain(payload)) return false;
    if (name === "update" && !isProjectUpdatePayload(payload)) return false;
    if (name === "delete" && !isProjectDeletePayload(payload)) return false;
    return bounded(payload, name === "set-description" ? MAX_DESCRIPTION_REQUEST_BYTES : MAX_REQUEST_BYTES);
}

export function isStartProjectCoordinatorRequest(projectId: unknown): boolean {
    return typeof projectId === "string" && PROJECT_ID.test(projectId);
}

function timedOut(error: unknown): boolean {
    const name = typeof error === "object" && error !== null && "name" in error
        ? (error as { readonly name?: unknown }).name
        : undefined;
    return name === "TimeoutError" || name === "AbortError";
}

function rawMessage(error: unknown): string {
    return error instanceof Error && error.message !== "" ? error.message : NO_ANSWER;
}

function oversizedLine(error: unknown): boolean {
    return error instanceof Error && OVERSIZED_LINE_MESSAGE.test(error.message);
}

async function throughHost(socketPath: string, name: string, payload: Record<string, unknown>): Promise<ProjectsResult<unknown>> {
    try {
        const value = await requestExtensionThroughHost(
            socketPath,
            PROJECTS_EXTENSION_ID,
            name,
            JSON.parse(JSON.stringify(payload)) as JsonValue,
            AbortSignal.timeout(15_000),
            { maxLineBytes: MAX_REPLY_BYTES },
        );
        if (!bounded(value, MAX_REPLY_BYTES)) return { ok: false, reason: TOO_LARGE };
        return { ok: true, value };
    } catch (error) {
        const reason = timedOut(error) ? NO_ANSWER_IN_TIME : oversizedLine(error) ? TOO_LARGE : rawMessage(error);
        console.warn(`Project ${name} failed: ${rawMessage(error)}`);
        return { ok: false, reason };
    }
}

export type StartProjectCoordinatorRequester = (
    socketPath: string,
    projectId: string,
    signal: AbortSignal,
) => Promise<unknown>;

export async function requestCoordinatorThroughSocket(
    socketPath: string,
    projectId: string,
    signal: AbortSignal,
): Promise<unknown> {
    const connection = await connectHost({ socketPath, signal, maxLineBytes: MAX_COORDINATOR_REPLY_BYTES });
    let abort: (() => void) | undefined;
    try {
        const cancelled = new Promise<never>((_, reject) => {
            abort = () => reject(signal.reason ?? new Error("Cancelled"));
            signal.addEventListener("abort", abort, { once: true });
            if (signal.aborted) abort();
        });
        return await Promise.race([
            (async () => {
                await connection.send({
                    type: "start_project_coordinator",
                    project_id: projectId,
                });
                return connection.receive();
            })(),
            cancelled,
        ]);
    } finally {
        if (abort !== undefined) signal.removeEventListener("abort", abort);
        connection.close();
    }
}

export async function startProjectCoordinatorThroughIpc(
    socketPath: string,
    projectId: string,
    requestCoordinator: StartProjectCoordinatorRequester = requestCoordinatorThroughSocket,
): Promise<StartProjectCoordinatorResult> {
    try {
        const reply = await requestCoordinator(socketPath, projectId, AbortSignal.timeout(COORDINATOR_TIMEOUT_MS));
        if (!plain(reply) || !bounded(reply, MAX_COORDINATOR_REPLY_BYTES)) {
            console.warn("Project start_project_coordinator failed: host did not answer");
            return { ok: false, reason: NO_ANSWER };
        }
        if (reply.type === "agent_start_failed") {
            const reason = typeof reply.reason === "string" && reply.reason.length > 0 ? reply.reason : COORDINATOR_FAILED;
            console.warn(`Project start_project_coordinator failed: ${reason}`);
            return { ok: false, reason };
        }
        if (reply.type !== "agent_ready"
            || typeof reply.agent_id !== "string"
            || reply.agent_id.length === 0
            || typeof reply.workspace !== "string"
            || reply.workspace.length === 0) {
            return { ok: false, reason: NO_ANSWER };
        }
        return { ok: true, agentId: reply.agent_id, workspace: reply.workspace };
    } catch (error) {
        console.warn(`Project start_project_coordinator failed: ${rawMessage(error)}`);
        return { ok: false, reason: timedOut(error) ? NO_ANSWER_IN_TIME : NO_ANSWER };
    }
}

export interface ProjectWiring {
    readonly socketPath: () => string | undefined;
    readonly fromWindow: (event: { readonly sender: WebContents }) => boolean;
    /** Whether Projects was on when the desktop started. */
    readonly enabled: boolean;
}

export function registerProjectHandlers({ socketPath, fromWindow, enabled }: ProjectWiring): void {
    // The preload asks once per window load whether to expose the projects bridge at all.
    ipcMain.on(CHANNELS.projectsEnabled, (event) => {
        event.returnValue = fromWindow(event) && enabled;
    });
    ipcMain.handle(CHANNELS.projects, async (event, name: unknown, payload: unknown): Promise<ProjectsResult<unknown>> => {
        if (!fromWindow(event) || event.senderFrame !== event.sender.mainFrame) return { ok: false, reason: NOT_THE_WINDOW };
        if (!enabled) return { ok: false, reason: PROJECTS_OFF_MESSAGE };
        if (!isProjectRequest(name, payload)) return { ok: false, reason: INVALID };
        const socket = socketPath();
        if (socket === undefined) return { ok: false, reason: NOT_RUNNING };
        return throughHost(socket, name as string, payload);
    });
    ipcMain.handle(CHANNELS.projectStartCoordinator, async (event, projectId: unknown): Promise<StartProjectCoordinatorResult> => {
        if (!fromWindow(event) || event.senderFrame !== event.sender.mainFrame) return { ok: false, reason: NOT_THE_WINDOW };
        if (!enabled) return { ok: false, reason: PROJECTS_OFF_MESSAGE };
        if (!isStartProjectCoordinatorRequest(projectId)) return { ok: false, reason: INVALID_COORDINATOR };
        const socket = socketPath();
        if (socket === undefined) return { ok: false, reason: NOT_RUNNING };
        return startProjectCoordinatorThroughIpc(socket, projectId as string);
    });
}
