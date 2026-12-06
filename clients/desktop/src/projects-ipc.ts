import { ipcMain, type WebContents } from "electron";

import type { JsonValue } from "../../../src/sdk/json.ts";
import { requestExtensionThroughHost } from "../../../src/host/extension-request-client.ts";
import { CHANNELS } from "./channels.ts";
import { PROJECTS_EXTENSION_ID, type ProjectsResult } from "../../ui/src/protocol/projects.ts";

const MAX_REQUEST_BYTES = 64 * 1024;
const MAX_REPLY_BYTES = 4 * 1024 * 1024;
const NAMES = ["list", "get"] as const;
const NOT_THE_WINDOW = "That window cannot read projects.";
const NOT_RUNNING = "The host is not running. Restart Vera and try again.";
const INVALID = "Invalid project request.";
const TOO_LARGE = "The project reply is too large.";
const NO_ANSWER = "The host did not answer the project request.";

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

export function isProjectRequest(name: unknown, payload: unknown): payload is Record<string, unknown> {
    return typeof name === "string" && (NAMES as readonly string[]).includes(name) && plain(payload) && bounded(payload, MAX_REQUEST_BYTES);
}

async function throughHost(socketPath: string, name: string, payload: Record<string, unknown>): Promise<ProjectsResult<unknown>> {
    try {
        const value = await requestExtensionThroughHost(
            socketPath,
            PROJECTS_EXTENSION_ID,
            name,
            JSON.parse(JSON.stringify(payload)) as JsonValue,
            AbortSignal.timeout(15_000),
        );
        if (!bounded(value, MAX_REPLY_BYTES)) return { ok: false, reason: TOO_LARGE };
        return { ok: true, value };
    } catch (error) {
        const reason = error instanceof Error && error.message !== "" ? error.message : NO_ANSWER;
        console.warn(`Project ${name} failed: ${reason}`);
        return { ok: false, reason };
    }
}

export interface ProjectWiring {
    readonly socketPath: () => string | undefined;
    readonly fromWindow: (event: { readonly sender: WebContents }) => boolean;
}

export function registerProjectHandlers({ socketPath, fromWindow }: ProjectWiring): void {
    ipcMain.handle(CHANNELS.projects, async (event, name: unknown, payload: unknown): Promise<ProjectsResult<unknown>> => {
        if (!fromWindow(event) || event.senderFrame !== event.sender.mainFrame) return { ok: false, reason: NOT_THE_WINDOW };
        if (!isProjectRequest(name, payload)) return { ok: false, reason: INVALID };
        const socket = socketPath();
        if (socket === undefined) return { ok: false, reason: NOT_RUNNING };
        return throughHost(socket, name as string, payload);
    });
}
