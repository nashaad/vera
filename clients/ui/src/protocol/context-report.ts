import type { ContextReportRequest as HostRequest, ContextReportResponse } from "../../../../src/host/context-report.ts";

export type ContextReportRequest = Omit<Extract<HostRequest, { part: "summary" }>, "type" | "agent_id">
    | Omit<Extract<HostRequest, { snapshot: string }>, "type" | "agent_id">;
export type ContextReportResult =
    | ({ readonly ok: true } & Extract<ContextReportResponse, { type: "context_report" }>)
    | { readonly ok: false; readonly kind: "stale" | "unavailable" | "unsupported" | "invalid" };
