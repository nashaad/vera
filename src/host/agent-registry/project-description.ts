import type {
    ProjectDescriptionEffect,
    ToolOutput,
    WriteDescriptionEffect,
} from "../../tools/types.ts";
import type { AgentRegistry } from "../agent-registry.ts";

const STALE_MESSAGE = "The description changed since you read it. Call read_description and apply your change to the current text.";
const OVER_CAP_MESSAGE = "The description is over 65536 bytes. Shorten it.";
const TOO_LARGE_MESSAGE = "The description file is over 65536 bytes, so it was not read. Write a shorter replacement with base_version \"oversized\".";

interface ProjectSessionPlan {
    readonly id: string;
    readonly role: "coordinator" | "thread";
    readonly folder: string;
}

interface ProjectLookup {
    readonly project: ProjectSessionPlan | null;
}

interface ProjectDescription {
    readonly text: string;
    readonly version: string;
}

export function isProjectDescriptionEffect(
    effect: { readonly type: string },
): effect is ProjectDescriptionEffect {
    return effect.type === "read_description" || effect.type === "write_description";
}

export async function applyProjectDescriptionEffect(
    registry: AgentRegistry,
    callerId: string,
    effect: ProjectDescriptionEffect,
    signal: AbortSignal,
): Promise<ToolOutput> {
    const caller = await coordinatorPlan(registry, callerId, signal);
    if (caller === undefined) return failure("This session is not a project coordinator.");
    try {
        if (effect.type === "read_description") return await readDescription(registry, caller.id, signal);
        return await writeDescription(registry, caller.id, effect, signal);
    } catch (error) {
        return failure(descriptionMessage(error));
    }
}

async function readDescription(
    registry: AgentRegistry,
    projectId: string,
    signal: AbortSignal,
): Promise<ToolOutput> {
    const description = await projectRequest(registry, "get-description", {
        project_id: projectId,
    }, signal) as ProjectDescription;
    return success(JSON.stringify({
        text: description.text,
        version: description.version,
    }));
}

async function writeDescription(
    registry: AgentRegistry,
    projectId: string,
    effect: WriteDescriptionEffect,
    signal: AbortSignal,
): Promise<ToolOutput> {
    const result = await projectRequest(registry, "set-description", {
        project_id: projectId,
        text: effect.text,
        base_version: effect.baseVersion,
    }, signal) as { readonly version: string };
    return success(JSON.stringify({ version: result.version }));
}

async function coordinatorPlan(
    registry: AgentRegistry,
    callerId: string,
    signal: AbortSignal,
): Promise<ProjectSessionPlan | undefined> {
    let lookup: ProjectLookup;
    try {
        lookup = await projectRequest(registry, "for-session", {
            session_id: callerId,
        }, signal) as ProjectLookup;
    } catch {
        return undefined;
    }
    return lookup.project !== null && lookup.project.role === "coordinator"
        ? lookup.project
        : undefined;
}

async function projectRequest(
    registry: AgentRegistry,
    name: string,
    payload: Record<string, unknown>,
    signal: AbortSignal,
): Promise<unknown> {
    const request = registry.options.projectRequest;
    if (request === undefined) throw new Error("Projects are unavailable.");
    return await request(name, payload as never, signal);
}

function descriptionMessage(error: unknown): string {
    const refusal = error as { readonly status?: unknown; readonly code?: unknown; readonly message?: unknown };
    const message = typeof refusal?.message === "string" ? refusal.message : String(error);
    if (refusal?.status === 409 && refusal.code === "stale_description_version") return STALE_MESSAGE;
    if (refusal?.status === 409 && message.startsWith("project description is larger than 65536 bytes")) {
        return TOO_LARGE_MESSAGE;
    }
    if (refusal?.status === 400 && message.startsWith("description exceeds the 65536-byte limit")) {
        return OVER_CAP_MESSAGE;
    }
    return message;
}

function success(output: string): ToolOutput {
    return { kind: "output", output, isError: false };
}

function failure(output: string): ToolOutput {
    return { kind: "output", output, isError: true };
}
