import type { HealthMark, HealthReport, HealthWarning } from "../../packages/arc/src/health/report-types.ts";

export function warning(key: string, extra: Partial<HealthWarning> = {}): HealthWarning {
    return { key, kind: "stuck", basis: "recorded", title: `Title ${key}`, explanation: `Explains ${key}.`, taskIds: ["mbp-1"], moreTasks: 0, ...extra };
}

export function sources(extra: Partial<HealthReport["sources"]> = {}): HealthReport["sources"] {
    const omitted = { openTasks: 0, finishedTasks: 0, bodies: 0, shortenedBodies: 0, shortenedNotes: [], omittedNotes: [] };
    return { openTasks: 3, finishedTasks: 2, bodiesRead: ["mbp-1"], omitted, notes: [], eventSequence: 0, dropped: 0, ...extra };
}

export function report(extra: Partial<HealthReport> = {}): HealthReport {
    return {
        assessedAt: "2026-12-20T11:00:00Z",
        provider: "prov",
        model: "model-x",
        status: "needs_attention",
        summary: "",
        counts: { open: 0, byPriority: [], inProgress: 0, blocked: 0, queued: 0 },
        warnings: [],
        chains: [],
        outside: [],
        possibleLinks: [],
        related: [],
        suggestions: [],
        proposedPriorities: [],
        sources: sources(),
        ...extra,
    };
}

export function snooze(key: string, until: string | null): HealthMark {
    return { kind: "warning", key, until, createdAt: "2026-12-19T00:00:00Z" };
}
