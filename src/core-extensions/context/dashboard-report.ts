import type {
    VeraClientSession,
    VeraClientSessionUsageRow,
} from "../../sdk/extensions.ts";
import { shortSessionId } from "../../session-id.ts";

/**
 * The dashboard's information model.
 *
 * Plain session and model facts, with no terminal in them: the same object
 * renders as a TUI overlay, a GUI page, or a sidebar. Every number here is
 * derived from what the host reported; nothing is invented to fill a gap, and
 * a missing fact stays missing so the view can say `unavailable` instead of
 * showing a confident zero.
 */

export type DashboardSort = "context" | "tokens" | "cost" | "recent";

export interface DashboardTokenTotals {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cachedInputTokens: number;
    /** Absent when no call reported cache writes. */
    readonly cacheWriteInputTokens?: number;
    readonly reasoningTokens: number;
    readonly totalTokens: number;
}

export interface DashboardHealth {
    readonly sessions: number;
    readonly active: number;
    readonly failed: number;
    readonly calls: number;
    readonly tokens: DashboardTokenTotals;
    /** Absent when no call in the loaded set reported a price. */
    readonly cost?: number;
    readonly unpricedCalls: number;
    /** Rows the totals were computed from. */
    readonly loadedSessions: number;
    /** Rows in the whole listing, when the host reported it. */
    readonly totalSessions?: number;
    /** True while pages remain, so the totals above are partial. */
    readonly partial: boolean;
}

export interface DashboardActiveRow {
    readonly id: string;
    readonly title: string;
    readonly status: VeraClientSession["status"];
    readonly workspace: string;
    readonly model?: string;
    readonly contextTokens?: number;
    readonly contextCapacity?: number;
    readonly contextEstimated?: boolean;
    readonly failing: boolean;
}

export interface DashboardContextRow {
    readonly id: string;
    readonly title: string;
    readonly tokens: number;
    readonly capacity?: number;
    /** Absent when the model's window is unknown; never a guessed denominator. */
    readonly percentOfCapacity?: number;
    readonly estimated: boolean;
    readonly measuredAt?: string;
}

export interface DashboardModelRow {
    readonly provider: string;
    readonly model: string;
    readonly sessions: number;
    readonly calls: number;
    readonly durationMs: number;
    readonly tokens: DashboardTokenTotals;
    readonly cost?: number;
    readonly unpricedCalls: number;
}

export interface DashboardFailureGroup {
    readonly provider: string;
    readonly model: string;
    readonly kind: string;
    readonly sessions: number;
    readonly occurrences: number;
    readonly lastSeenAt: string;
    readonly lastDetail: string;
    /** True for a failure the user fixes with money rather than with code. */
    readonly allowance: boolean;
}

export interface DashboardSessionRow {
    readonly id: string;
    readonly title: string;
    readonly workspace: string;
    readonly status: VeraClientSession["status"];
    readonly live: boolean;
    readonly model?: string;
    readonly contextTokens?: number;
    readonly contextCapacity?: number;
    readonly calls?: number;
    readonly totalTokens?: number;
    readonly cost?: number;
    readonly updatedAt?: string;
}

export interface DashboardReport {
    readonly health: DashboardHealth;
    readonly active: readonly DashboardActiveRow[];
    readonly largestContexts: readonly DashboardContextRow[];
    readonly usageByModel: readonly DashboardModelRow[];
    readonly failures: readonly DashboardFailureGroup[];
    readonly sessions: readonly DashboardSessionRow[];
}

export interface BuildDashboardOptions {
    readonly sort: DashboardSort;
    /** Absent when the host did not report a listing size. */
    readonly totalSessions?: number;
    readonly partial: boolean;
    readonly largestContextLimit?: number;
}

const DEFAULT_LARGEST_CONTEXTS = 5;

export function buildDashboardReport(
    sessions: readonly VeraClientSession[],
    options: BuildDashboardOptions,
): DashboardReport {
    return {
        health: dashboardHealth(sessions, options),
        active: activeRows(sessions),
        largestContexts: largestContextRows(
            sessions,
            options.largestContextLimit ?? DEFAULT_LARGEST_CONTEXTS,
        ),
        usageByModel: usageByModelRows(sessions),
        failures: failureGroups(sessions),
        sessions: sessionRows(sessions, options.sort),
    };
}

function dashboardHealth(
    sessions: readonly VeraClientSession[],
    options: BuildDashboardOptions,
): DashboardHealth {
    const rows = sessions.flatMap((session) => session.facts?.usage?.rows ?? []);
    const cost = sumCost(rows);
    return {
        sessions: sessions.length,
        active: sessions.filter(isActive).length,
        failed: sessions.filter((session) => session.status === "failed").length,
        calls: rows.reduce((total, row) => total + row.calls, 0),
        tokens: sumTokens(rows),
        ...(cost === undefined ? {} : { cost }),
        unpricedCalls: rows.reduce(
            (total, row) => total + row.callsWithoutCost,
            0,
        ),
        loadedSessions: sessions.length,
        ...(options.totalSessions === undefined
            ? {}
            : { totalSessions: options.totalSessions }),
        partial: options.partial,
    };
}

function activeRows(
    sessions: readonly VeraClientSession[],
): readonly DashboardActiveRow[] {
    return sessions.filter(isActive).map((session) => {
        const context = session.facts?.context;
        const model = session.facts?.model;
        return {
            id: session.id,
            title: sessionTitle(session),
            status: session.status,
            workspace: session.workspace,
            ...(model === undefined
                ? {}
                : { model: `${model.provider}/${model.model}` }),
            ...(context === undefined ? {} : {
                contextTokens: context.tokens,
                ...(context.capacity === undefined
                    ? {}
                    : { contextCapacity: context.capacity }),
                contextEstimated: context.estimated,
            }),
            failing: session.facts?.failure !== undefined,
        };
    }).sort((left, right) =>
        (right.contextTokens ?? -1) - (left.contextTokens ?? -1)
        || left.title.localeCompare(right.title)
    );
}

function largestContextRows(
    sessions: readonly VeraClientSession[],
    limit: number,
): readonly DashboardContextRow[] {
    return sessions.flatMap((session) => {
        const context = session.facts?.context;
        if (context === undefined) return [];
        return [{
            id: session.id,
            title: sessionTitle(session),
            tokens: context.tokens,
            ...(context.capacity === undefined ? {} : {
                capacity: context.capacity,
                percentOfCapacity: context.capacity === 0
                    ? 0
                    : Math.round(context.tokens / context.capacity * 100),
            }),
            estimated: context.estimated,
            ...(context.measuredAt === undefined
                ? {}
                : { measuredAt: context.measuredAt }),
        } satisfies DashboardContextRow];
    }).sort((left, right) =>
        right.tokens - left.tokens || left.title.localeCompare(right.title)
    ).slice(0, limit);
}

function usageByModelRows(
    sessions: readonly VeraClientSession[],
): readonly DashboardModelRow[] {
    const grouped = new Map<string, {
        provider: string;
        model: string;
        sessions: Set<string>;
        rows: VeraClientSessionUsageRow[];
    }>();
    for (const session of sessions) {
        for (const row of session.facts?.usage?.rows ?? []) {
            const key = `${row.provider}\u0000${row.model}`;
            const prior = grouped.get(key) ?? {
                provider: row.provider,
                model: row.model,
                sessions: new Set<string>(),
                rows: [],
            };
            prior.sessions.add(session.id);
            prior.rows.push(row);
            grouped.set(key, prior);
        }
    }
    return [...grouped.values()].map((group) => {
        const cost = sumCost(group.rows);
        return {
            provider: group.provider,
            model: group.model,
            sessions: group.sessions.size,
            calls: group.rows.reduce((total, row) => total + row.calls, 0),
            durationMs: group.rows.reduce(
                (total, row) => total + row.durationMs,
                0,
            ),
            tokens: sumTokens(group.rows),
            ...(cost === undefined ? {} : { cost }),
            unpricedCalls: group.rows.reduce(
                (total, row) => total + row.callsWithoutCost,
                0,
            ),
        } satisfies DashboardModelRow;
    }).sort((left, right) =>
        right.tokens.totalTokens - left.tokens.totalTokens
        || left.model.localeCompare(right.model)
    );
}

function failureGroups(
    sessions: readonly VeraClientSession[],
): readonly DashboardFailureGroup[] {
    const grouped = new Map<string, {
        provider: string;
        model: string;
        kind: string;
        sessions: Set<string>;
        occurrences: number;
        lastSeenAt: string;
        lastDetail: string;
    }>();
    for (const session of sessions) {
        const failure = session.facts?.failure;
        if (failure === undefined) continue;
        const key = `${failure.provider}/${failure.model}::${failure.kind}`;
        const prior = grouped.get(key);
        if (prior === undefined) {
            grouped.set(key, {
                provider: failure.provider,
                model: failure.model,
                kind: failure.kind,
                sessions: new Set([session.id]),
                occurrences: 1,
                lastSeenAt: failure.at,
                lastDetail: failure.detail,
            });
            continue;
        }
        prior.sessions.add(session.id);
        prior.occurrences += 1;
        if (failure.at >= prior.lastSeenAt) {
            prior.lastSeenAt = failure.at;
            prior.lastDetail = failure.detail;
        }
    }
    return [...grouped.values()].map((group) => ({
        provider: group.provider,
        model: group.model,
        kind: group.kind,
        sessions: group.sessions.size,
        occurrences: group.occurrences,
        lastSeenAt: group.lastSeenAt,
        lastDetail: group.lastDetail,
        allowance: isAllowanceFailure(group.lastDetail),
    })).sort((left, right) =>
        right.occurrences - left.occurrences
        || right.lastSeenAt.localeCompare(left.lastSeenAt)
    );
}

function sessionRows(
    sessions: readonly VeraClientSession[],
    sort: DashboardSort,
): readonly DashboardSessionRow[] {
    return sessions.map((session) => {
        const rows = session.facts?.usage?.rows;
        const context = session.facts?.context;
        const model = session.facts?.model;
        const cost = rows === undefined ? undefined : sumCost(rows);
        return {
            id: session.id,
            title: sessionTitle(session),
            workspace: session.workspace,
            status: session.status,
            live: session.live,
            ...(model === undefined
                ? {}
                : { model: `${model.provider}/${model.model}` }),
            ...(context === undefined ? {} : {
                contextTokens: context.tokens,
                ...(context.capacity === undefined
                    ? {}
                    : { contextCapacity: context.capacity }),
            }),
            ...(rows === undefined ? {} : {
                calls: rows.reduce((total, row) => total + row.calls, 0),
                totalTokens: sumTokens(rows).totalTokens,
            }),
            ...(cost === undefined ? {} : { cost }),
            ...(session.updatedAt === undefined
                ? {}
                : { updatedAt: session.updatedAt }),
        } satisfies DashboardSessionRow;
    }).sort(sessionComparator(sort));
}

/**
 * Rows with the fact rank above rows without it, whatever the direction. A
 * session whose usage was never loaded is not a session that spent nothing,
 * and sorting it in among the zeroes would say that it was.
 */
function sessionComparator(
    sort: DashboardSort,
): (left: DashboardSessionRow, right: DashboardSessionRow) => number {
    const key = (row: DashboardSessionRow): number | undefined =>
        sort === "context"
            ? row.contextTokens
            : sort === "tokens"
            ? row.totalTokens
            : sort === "cost"
            ? row.cost
            : undefined;
    return (left, right) => {
        if (sort === "recent") {
            return (right.updatedAt ?? "").localeCompare(left.updatedAt ?? "")
                || left.title.localeCompare(right.title);
        }
        const leftKey = key(left);
        const rightKey = key(right);
        if (leftKey === undefined && rightKey === undefined) {
            return left.title.localeCompare(right.title);
        }
        if (leftKey === undefined) return 1;
        if (rightKey === undefined) return -1;
        return rightKey - leftKey || left.title.localeCompare(right.title);
    };
}

function sumTokens(
    rows: readonly VeraClientSessionUsageRow[],
): DashboardTokenTotals {
    return rows.reduce<DashboardTokenTotals>((totals, row) => ({
        inputTokens: totals.inputTokens + row.inputTokens,
        outputTokens: totals.outputTokens + row.outputTokens,
        cachedInputTokens: totals.cachedInputTokens + row.cachedInputTokens,
        ...(totals.cacheWriteInputTokens === undefined
                && row.cacheWriteInputTokens === undefined
            ? {}
            : {
                cacheWriteInputTokens: (totals.cacheWriteInputTokens ?? 0)
                    + (row.cacheWriteInputTokens ?? 0),
            }),
        reasoningTokens: totals.reasoningTokens + row.reasoningTokens,
        totalTokens: totals.totalTokens + row.totalTokens,
    }), {
        inputTokens: 0,
        outputTokens: 0,
        cachedInputTokens: 0,
        reasoningTokens: 0,
        totalTokens: 0,
    });
}

/** Undefined when nothing reported a price, which is not the same as free. */
function sumCost(
    rows: readonly VeraClientSessionUsageRow[],
): number | undefined {
    const priced = rows.filter((row) => row.cost !== undefined);
    return priced.length === 0
        ? undefined
        : priced.reduce((total, row) => total + (row.cost ?? 0), 0);
}

/**
 * Credit and allowance exhaustion, named from the failure text. A heuristic
 * over prose, so it only ever adds a label; it never suppresses a row or
 * changes a count. Replace it with the runtime's own classification once
 * that work lands.
 */
function isAllowanceFailure(detail: string): boolean {
    const text = detail.toLowerCase();
    return text.includes("insufficient credit")
        || text.includes("insufficient_quota")
        || text.includes("quota exceeded")
        || text.includes("billing")
        || text.includes("payment required")
        || text.includes("credit balance");
}

function isActive(session: VeraClientSession): boolean {
    return session.live
        && (session.status === "working" || session.status === "waiting");
}

function sessionTitle(session: VeraClientSession): string {
    return session.title ?? shortSessionId(session.id);
}
