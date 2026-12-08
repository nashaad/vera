export const THREAD_REPORT_STATUSES = [
    "working",
    "needs_you",
    "ready_for_review",
    "done",
] as const;

export type ThreadReportStatus = (typeof THREAD_REPORT_STATUSES)[number];

export function isThreadReportStatus(value: unknown): value is ThreadReportStatus {
    return typeof value === "string" && (THREAD_REPORT_STATUSES as readonly string[]).includes(value);
}
