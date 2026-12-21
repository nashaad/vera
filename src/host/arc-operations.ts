import { dirname, isAbsolute, join } from "node:path";
import type { ArcOperationName } from "../../packages/arc/src/index.ts";
import type { ArcOperationStatus } from "../../packages/arc/src/operations.ts";
import type { HostArcDatabase } from "./arc-store.ts";
import type { createHostArcOwner } from "./arc-lifecycle.ts";
import type { ArcRequest, ArcResult, ArcFailed } from "./arc-wire.ts";
import { MAX_FRAME_BYTES } from "./connection.ts";
import { decorateTaskSessionResult } from "./arc-session-titles.ts";
import type { SessionTitleLookup } from "./session-titles.ts";
import type { SessionWorkspaceLookup } from "./session-workspaces.ts";
import type { HostArcRecentTaskSession, HostArcTask } from "./arc-result-types.ts";
import { ArcStoreError } from "../../packages/arc/src/errors.ts";
import { AssessmentError, type ArcAssessor } from "./arc-assessor.ts";

export interface HostArcAssessment {
    readonly assessor?: ArcAssessor;
    readonly signal?: AbortSignal;
}

function boundedMessage(message: string): string {
    return message.slice(0, 1024) || "Arc store is unavailable";
}

export type HostArcOwner = ReturnType<typeof createHostArcOwner<HostArcDatabase>>;
export async function executeHostArc(
    owner: HostArcOwner,
    request: ArcRequest,
    closed: () => boolean,
    readSessionTitles: SessionTitleLookup = async (ids) => ids.map(() => null),
    readSessionWorkspace: SessionWorkspaceLookup = async () => { throw new Error("Session lookup is unavailable."); },
    assessment: HostArcAssessment = {},
): Promise<ArcResult | ArcFailed | undefined> {
    if (request.type === "arc_ask_health") return answerAssessment(request, closed, assessment);
    const status = await owner.status();
    const recreation = owner.recreation();
    if (closed()) return undefined;
    let operations: typeof import("../../packages/arc/src/index.ts");
    try {
        operations = await import("../../packages/arc/src/index.ts");
    } catch {
        if (closed()) return undefined;
        const base = { request_id: request.request_id, operation: request.type };
        return request.type === "arc_status"
            ? { type: "arc_result", ...base, result: { state: "unavailable", reason: "Arc could not be loaded", ...recreation }, ...(recreation.recreatedThisRun ? { storeRecreated: true as const } : {}) }
            : { type: "arc_failed", ...base, code: "unavailable", message: "Arc could not be loaded" };
    }
    const { ArcOperationException, ARC_IMAGE_DIRECTORY, arcImageReferences, importArcDatabase, runArcOperation } = operations;
    if (closed()) return undefined;
    const handle = status.state === "ready" ? await owner.get().catch(() => undefined) : undefined;
    if (closed()) return undefined;
    const { type: _type, request_id: _requestId, ...params } = request;
    const imageDirectory = () => handle === undefined ? undefined : join(dirname(handle.path), ARC_IMAGE_DIRECTORY);
    const result = runArcOperation({
        store: () => handle?.store ?? null,
        get imageDirectory() { return imageDirectory(); },
        identity: () => ({ account: handle?.account ?? "", place: handle?.place ?? "" }),
        setPlace: place => {
            handle!.setPlace(place);
            return { account: handle!.account, place: handle!.place };
        },
        importSource: source => {
            if (!isAbsolute(source)) throw new ArcOperationException("invalid_request", "Import path must be absolute");
            return importArcDatabase(handle!.store, source);
        },
    }, request.type.slice(4) as ArcOperationName, params);
    let value: typeof result | ArcOperationStatus | HostArcRecentTaskSession | HostArcTask = result;
    if (request.type === "arc_status" && status.state === "unavailable" && typeof result === "object"
        && result !== null && "state" in result && result.state === "unavailable") value = { ...status, reason: boundedMessage(status.reason) };
    if (request.type === "arc_status" && value !== null && typeof value === "object" && "state" in value) {
        value = { ...value, ...recreation };
    }
    if (request.type === "arc_get_task" && value !== null && typeof value === "object" && "body" in value
        && typeof value.body === "string" && arcImageReferences(value.body).length > 0 && imageDirectory() !== undefined) {
        const directory = imageDirectory()!;
        const images = arcImageReferences(value.body).map(name => ({ name, path: join(directory, name) }));
        value = { ...value, images } as HostArcTask;
    }
    value = await decorateTaskSessionResult(request.type, value, readSessionTitles, closed) as typeof value;
    if (request.type === "arc_get_health" && value !== null && typeof value === "object" && "marks" in value) {
        value = { ...value, assessor: assessment.assessor?.current() ?? null } as typeof value;
    }
    if (request.type === "arc_get_recent_task_session" && value !== null && typeof value === "object"
        && "sessionId" in value && typeof value.sessionId === "string") {
        try {
            value = { ...value, workspace: await readSessionWorkspace(value.sessionId) };
        } catch (error) {
            if (closed()) return undefined;
            return {
                type: "arc_failed", request_id: request.request_id, operation: request.type, code: "unavailable",
                message: boundedMessage(error instanceof Error ? error.message : String(error)),
            };
        }
    }
    if (closed()) return undefined;
    const base = { request_id: request.request_id, operation: request.type };
    const response: ArcResult | ArcFailed = value !== null && typeof value === "object" && "code" in value && "message" in value
        ? { type: "arc_failed", ...base, code: value.code, message: boundedMessage(value.message) }
        : { type: "arc_result", ...base, result: value, ...(recreation.recreatedThisRun ? { storeRecreated: true as const } : {}) };
    if (Buffer.byteLength(JSON.stringify(response), "utf8") + 1 > MAX_FRAME_BYTES) {
        return { type: "arc_failed", ...base, code: "result_too_large", message: "Arc result exceeds the frame limit" };
    }
    return response;
}

async function answerAssessment(
    request: ArcRequest,
    closed: () => boolean,
    assessment: HostArcAssessment,
): Promise<ArcResult | ArcFailed | undefined> {
    const base = { request_id: request.request_id, operation: request.type };
    try {
        const { parseAskHealthEvidence } = await import("../../packages/arc/src/operation-validation.ts");
        const evidence = parseAskHealthEvidence(request.evidence);
        if (assessment.assessor === undefined) throw new AssessmentError("unavailable", "An assessment needs the running host.");
        const answer = await assessment.assessor.ask(evidence, assessment.signal ?? new AbortController().signal);
        if (closed()) return undefined;
        return { type: "arc_result", ...base, result: answer };
    } catch (error) {
        if (closed()) return undefined;
        if (error instanceof AssessmentError || error instanceof ArcStoreError) {
            return { type: "arc_failed", ...base, code: error.code as ArcFailed["code"], message: boundedMessage(error.message) };
        }
        return { type: "arc_failed", ...base, code: "unavailable", message: "An assessment could not run" };
    }
}
