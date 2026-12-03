import { arcOperationNames } from "../../packages/arc/src/operation-names.ts";
import type { ArcOperationErrorCode } from "../../packages/arc/src/index.ts";

export type HostArcOperation = typeof arcOperationNames[number];
export interface ArcRequest {
    readonly type: `arc_${HostArcOperation}`;
    readonly request_id: string;
    readonly [field: string]: unknown;
}
export interface ArcResult {
    readonly type: "arc_result";
    readonly request_id: string;
    readonly operation: ArcRequest["type"];
    readonly result: unknown;
    readonly storeRecreated?: true;
}
export interface ArcFailed {
    readonly type: "arc_failed";
    readonly request_id: string;
    readonly operation: ArcRequest["type"];
    readonly code: ArcOperationErrorCode | "result_too_large";
    readonly message: string;
}
export function parseArcRequest(value: Record<string, unknown>): ArcRequest | undefined {
    if (typeof value.type !== "string" || !value.type.startsWith("arc_")
        || !(arcOperationNames as readonly string[]).includes(value.type.slice(4))
        || typeof value.request_id !== "string" || value.request_id.length === 0
        || value.request_id.length > 256 || value.request_id.includes("\0")) return undefined;
    return value as ArcRequest;
}
export function isArcRequest(value: { readonly type: string }): value is ArcRequest {
    return value.type.startsWith("arc_") && (arcOperationNames as readonly string[]).includes(value.type.slice(4));
}
