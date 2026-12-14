import {
    copySessionLimitUsage,
    isMaxSpendUsd,
    isMaxToolCalls,
    isTurnDeadlineMs,
    type SessionLimits,
    type SessionLimitUsage,
    type SessionTotalLimit,
} from "../store/session-limits.ts";

/** The create_agent field. At least one limit is set. */
export interface CreateAgentLimits {
    readonly turn_deadline_ms?: number;
    readonly max_tool_calls?: number;
    readonly max_spend_usd?: number;
}

const WIRE_FIELDS: ReadonlySet<string> = new Set(["turn_deadline_ms", "max_tool_calls", "max_spend_usd"]);

export function isCreateAgentLimits(value: unknown): value is CreateAgentLimits {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    return keys.length > 0
        && keys.every((key) => WIRE_FIELDS.has(key))
        && (record.turn_deadline_ms === undefined || isTurnDeadlineMs(record.turn_deadline_ms))
        && (record.max_tool_calls === undefined || isMaxToolCalls(record.max_tool_calls))
        && (record.max_spend_usd === undefined || isMaxSpendUsd(record.max_spend_usd));
}

export function limitsFromWire(value: CreateAgentLimits): SessionLimits {
    return {
        ...(value.turn_deadline_ms === undefined ? {} : { turnDeadlineMs: value.turn_deadline_ms }),
        ...(value.max_tool_calls === undefined ? {} : { maxToolCalls: value.max_tool_calls }),
        ...(value.max_spend_usd === undefined ? {} : { maxSpendUsd: value.max_spend_usd }),
    };
}

export function limitsToWire(value: SessionLimits): CreateAgentLimits {
    return {
        ...(value.turnDeadlineMs === undefined ? {} : { turn_deadline_ms: value.turnDeadlineMs }),
        ...(value.maxToolCalls === undefined ? {} : { max_tool_calls: value.maxToolCalls }),
        ...(value.maxSpendUsd === undefined ? {} : { max_spend_usd: value.maxSpendUsd }),
    };
}

export type SessionLimitKind = SessionTotalLimit | "turn_deadline";

/** What one finished model call adds to the totals. */
export interface LimitCharge {
    readonly toolCalls: number;
    readonly spendUsd: number;
    readonly unpricedCalls: number;
}

export interface TurnLimitFacts extends Omit<SessionLimitUsage, "reached"> {
    readonly reached?: SessionLimitKind;
}

export interface SessionLimitMeterOptions {
    readonly limits: SessionLimits;
    readonly usage?: SessionLimitUsage;
    readonly save: (usage: SessionLimitUsage) => Promise<void>;
    /** Set for a background subagent. Answers the limit its parent has reached, if any. */
    readonly chargeParent?: (charge: LimitCharge) => Promise<SessionTotalLimit | undefined>;
}

const NO_USAGE: SessionLimitUsage = { toolCalls: 0, spendUsd: 0, unpricedCalls: 0 };

/** Counts one session's use against its limits. */
export class SessionLimitMeter {
    readonly limits: SessionLimits;
    private total: SessionLimitUsage;
    private deadline: ReturnType<typeof setTimeout> | undefined;
    private deadlinePassed = false;

    constructor(private readonly options: SessionLimitMeterOptions) {
        this.limits = options.limits;
        this.total = copySessionLimitUsage(options.usage ?? NO_USAGE);
    }

    /** Why the session may start no more work, or undefined while it may. */
    refusal(): string | undefined {
        if (this.total.reached === "max_tool_calls") {
            return `The session reached its limit of ${this.limits.maxToolCalls} tool calls`;
        }
        if (this.total.reached === "max_spend") {
            return `The session reached its spend limit of $${this.limits.maxSpendUsd}`;
        }
        return undefined;
    }

    /** Why the running turn must stop, or undefined while it may go on. */
    haltReason(): string | undefined {
        return this.refusal() ?? (this.deadlinePassed ? this.deadlineReason() : undefined);
    }

    facts(): TurnLimitFacts {
        const { reached, ...totals } = this.total;
        const limit = reached ?? (this.deadlinePassed ? "turn_deadline" : undefined);
        return { ...totals, ...(limit === undefined ? {} : { reached: limit }) };
    }

    /**
     * Calls that would pass the maximum are withheld as a batch and stay uncounted.
     * The parent is asked first, so a subagent's calls wait for the shared total.
     * Answers the limit reached here or further up.
     */
    async charge(charge: LimitCharge): Promise<SessionTotalLimit | undefined> {
        if (charge.toolCalls === 0 && charge.spendUsd === 0 && charge.unpricedCalls === 0) return this.total.reached;
        const parentReached = await this.options.chargeParent?.(charge).catch(() => undefined);
        return this.add(charge, parentReached);
    }

    private add(charge: LimitCharge, reachedElsewhere?: SessionTotalLimit): SessionTotalLimit | undefined {
        const { maxToolCalls, maxSpendUsd } = this.limits;
        const toolCalls = this.total.toolCalls + charge.toolCalls;
        const spendUsd = this.total.spendUsd + charge.spendUsd;
        let reached = this.total.reached ?? reachedElsewhere;
        if (reached === undefined && maxToolCalls !== undefined && toolCalls > maxToolCalls) {
            reached = "max_tool_calls";
        }
        if (reached === undefined && maxSpendUsd !== undefined && spendUsd >= maxSpendUsd) {
            reached = "max_spend";
        }
        this.total = {
            toolCalls: reached === undefined ? toolCalls : this.total.toolCalls,
            spendUsd,
            unpricedCalls: this.total.unpricedCalls + charge.unpricedCalls,
            ...(reached === undefined ? {} : { reached }),
        };
        // A store that cannot append also fails the next message, which is where it is reported.
        void this.options.save(this.total).catch(() => {});
        return reached;
    }

    startTurn(onDeadline: (reason: string) => void): void {
        this.endTurn();
        const { turnDeadlineMs } = this.limits;
        if (turnDeadlineMs === undefined) return;
        this.deadline = setTimeout(() => {
            this.deadline = undefined;
            this.deadlinePassed = true;
            onDeadline(this.deadlineReason());
        }, turnDeadlineMs);
    }

    endTurn(): void {
        clearTimeout(this.deadline);
        this.deadline = undefined;
        this.deadlinePassed = false;
    }

    private deadlineReason(): string {
        return `The turn reached its deadline of ${(this.limits.turnDeadlineMs ?? 0) / 1_000} s`;
    }
}

const REACHED_LIMITS: ReadonlySet<unknown> = new Set<SessionLimitKind>(["turn_deadline", "max_tool_calls", "max_spend"]);

export function isTurnLimitFacts(value: unknown): value is TurnLimitFacts {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
    const facts = value as Record<string, unknown>;
    return isCount(facts.toolCalls)
        && isCount(facts.unpricedCalls)
        && typeof facts.spendUsd === "number" && Number.isFinite(facts.spendUsd) && facts.spendUsd >= 0
        && (facts.reached === undefined || REACHED_LIMITS.has(facts.reached));
}

function isCount(value: unknown): boolean {
    return Number.isSafeInteger(value) && (value as number) >= 0;
}
