import { readdirSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { effectiveCatalog } from "../model/catalog.ts";
import type { ModelPricing } from "../model/catalog-shape.ts";
import { listedPricing } from "../model/price-list.ts";
import type { ModelUsage } from "../model/types.ts";
import { priceModelCall } from "../model/call-price.ts";
import { fileReadStamp } from "../store/read-cache.ts";
import { isUsageSessionId } from "./usage-ids.ts";
import { decodeLine, fileLines, readUsageLines } from "./usage-lines.ts";
import {
    readWorkflowSpans,
    type WorkflowSpan,
} from "../sdk/workflow-journal.ts";
import {
    readSessionIndexMetadata,
    sessionIsSubagent,
    type SessionHeader,
} from "../store/session-store.ts";
import { sessionNamePath } from "../store/session-metadata.ts";
import type { ToolCallContent } from "../model/types.ts";
import { realToolCall } from "../tools/on-demand.ts";

export type UsageWindowId = "today" | "7d" | "30d" | "all";

export type UsageCostKind = "reported" | "estimated" | "mixed" | "unpriced";

export interface UsageWindow {
    readonly id: UsageWindowId;
    readonly start: string;
    readonly end: string;
}

export interface UsageMoney {
    readonly reported: number;
    readonly estimated: number;
    readonly combined: number;
    readonly unpricedCalls: number;
}

export interface UsageTotals {
    readonly spend: UsageMoney;
    readonly calls: number;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cachedInputTokens: number;
    readonly cacheWriteInputTokens: number;
    readonly totalTokens: number;
    readonly cacheHitRatio: number;
    readonly blendedPerMillion: number | undefined;
}

export interface UsageLifetime {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly calls: number;
    readonly compactions: number;
}

export type UsageTimelineBucket = "day" | "week" | "month";

export interface UsageTimelineModel {
    readonly provider: string;
    readonly model: string;
    readonly spend: number;
    /** Input plus output, including calls with no price. */
    readonly tokens: number;
}

export interface UsageTimelinePoint {
    /** Local date key of the first day in the bucket, `YYYY-MM-DD`. */
    readonly start: string;
    /** Local date key of the last day in the bucket, inclusive. */
    readonly end: string;
    readonly spend: number;
    readonly tokens: number;
    readonly byModel: readonly UsageTimelineModel[];
}

export interface UsageModelRow {
    readonly provider: string;
    readonly model: string;
    readonly calls: number;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cachedInputTokens: number;
    readonly cacheWriteInputTokens: number;
    readonly spend: number;
    readonly share: number;
    readonly kind: UsageCostKind;
    readonly tools: readonly UsageToolCount[];
}

export interface UsageToolCount {
    readonly name: string;
    readonly calls: number;
}

export type UsageCallKind =
    | "turn"
    | "compaction"
    | "ask"
    | "reviewer"
    | "oneshot"
    | "probe"
    | "workflow";

export interface UsageCallRow {
    readonly timestamp: string;
    readonly sessionId: string;
    readonly provider: string;
    readonly model: string;
    readonly kind: UsageCallKind;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly totalTokens: number;
    readonly cost: number;
    readonly costKind: "reported" | "estimated" | "unpriced";
    readonly tools: readonly string[];
}

export interface UsageSessionDetail {
    readonly session: UsageSessionRow;
    readonly totals: UsageTotals;
    readonly models: readonly UsageModelRow[];
    readonly children: readonly UsageSessionRow[];
    readonly calls: readonly UsageCallRow[];
}

export interface UsageSessionRow {
    readonly id: string;
    readonly title: string;
    readonly workspace: string;
    readonly workspaceLabel: string;
    readonly parentId?: string;
    readonly kind: "interactive" | "subagent";
    readonly calls: number;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly totalTokens: number;
    readonly own: number;
    readonly children: number;
    readonly combined: number;
    readonly costKind: UsageCostKind;
    readonly updatedAt: string;
    readonly models: readonly string[];
}

export interface UsageReport {
    readonly window: UsageWindow;
    readonly totals: UsageTotals;
    readonly prior?: UsageTotals;
    readonly timeline: readonly UsageTimelinePoint[];
    readonly timelineBucket: UsageTimelineBucket;
    readonly models: readonly UsageModelRow[];
    readonly sessions: readonly UsageSessionRow[];
    readonly hasEstimatedCalls: boolean;
}

export const USAGE_WINDOW_IDS: readonly UsageWindowId[] = [
    "today",
    "7d",
    "30d",
    "all",
];

export function isUsageWindowId(value: string): value is UsageWindowId {
    return (USAGE_WINDOW_IDS as readonly string[]).includes(value);
}

export interface FoldUsageReportOptions {
    readonly sessionDirectory: string;
    readonly window: UsageWindowId;
    readonly now?: Date;
    readonly catalogCacheDir?: string;
    /** The stored models.dev prices of the home being read. Absent means no listed prices. */
    readonly modelPricesPath?: string;
    readonly reviewLogPath?: string;
    /** Halcyon file journals, whose model calls count toward the totals only. */
    readonly workflowDirectory?: string;
}

interface IndexedSession {
    readonly id: string;
    readonly path: string;
    readonly header: SessionHeader;
    readonly title: string;
    readonly parentId?: string;
    readonly mtimeMs: number;
    readonly size: number;
    readonly updatedAt: string;
}

interface FileCallMemo {
    readonly size: number;
    readonly mtimeMs: number;
    readonly prices: string;
    readonly calls: readonly PricedCall[];
}

interface FileLifetimeMemo extends UsageLifetime {
    readonly size: number;
    readonly mtimeMs: number;
}

const FILE_CALL_MEMO = new Map<string, FileCallMemo>();
const TOOL_REVIEW = Buffer.from('"tool_review"');
let REVIEW_LOG_MEMO: {
    readonly path: string;
    readonly ino: number;
    readonly prices: string;
    readonly offset: number;
    readonly calls: readonly PricedCall[];
} | undefined;
const SESSION_INDEX_MEMO = new Map<string, {
    readonly nameMtimeMs: number;
    readonly session: IndexedSession;
}>();
const FOLD_CONCURRENCY = 32;
const LIFETIME_FILE_LIMIT = 4096;

interface SessionUsageEntry {
    readonly kind: UsageCallKind;
    readonly timestamp: string;
    readonly provider?: string;
    readonly model?: string;
    readonly usage?: ModelUsage;
    readonly content?: unknown;
}

// One directory index and a bounded file counter cache per page server.
export class UsageLifetimeCache {
    private directory: {
        readonly path: string;
        readonly mtimeMs: number;
        readonly sessions: Map<string, IndexedSession>;
    } | undefined;
    private readonly files = new Map<string, FileLifetimeMemo>();

    constructor(private readonly fileLimit: number = LIFETIME_FILE_LIMIT) {}

    async sessionIndex(directory: string): Promise<Map<string, IndexedSession>> {
        let mtimeMs: number;
        try {
            mtimeMs = (await stat(directory)).mtimeMs;
        } catch {
            return new Map();
        }
        const hit = this.directory;
        if (
            hit !== undefined
            && hit.path === directory
            && hit.mtimeMs === mtimeMs
        ) {
            return hit.sessions;
        }
        const sessions = await indexSessionFiles(directory);
        this.directory = { path: directory, mtimeMs, sessions };
        return sessions;
    }

    async fileCounts(session: IndexedSession): Promise<UsageLifetime> {
        const hit = this.files.get(session.path);
        if (
            hit !== undefined
            && hit.size === session.size
            && hit.mtimeMs === session.mtimeMs
        ) {
            this.files.delete(session.path);
            this.files.set(session.path, hit);
            return hit;
        }
        const counts = await countSessionLifetime(session);
        if (this.files.size >= Math.max(1, this.fileLimit)) {
            const oldest = this.files.keys().next().value;
            if (oldest !== undefined) this.files.delete(oldest);
        }
        this.files.set(session.path, {
            size: session.size,
            mtimeMs: session.mtimeMs,
            ...counts,
        });
        return counts;
    }
}

interface PricedCall {
    readonly timestamp: string;
    readonly sessionId: string;
    readonly provider: string;
    readonly model: string;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cachedInputTokens: number;
    readonly cacheWriteInputTokens: number;
    readonly totalTokens: number;
    readonly kind: "reported" | "estimated" | "unpriced";
    readonly callKind: UsageCallKind;
    readonly cost: number;
    readonly tools: readonly string[];
}

export async function foldUsageReport(
    options: FoldUsageReportOptions,
): Promise<UsageReport> {
    const now = options.now ?? new Date();
    const bounds = windowBounds(options.window, now);
    const priorRange = options.window === "all"
        ? undefined
        : priorBounds(options.window, now);
    const scanStartMs = priorRange?.start.getTime() ?? bounds.start.getTime();
    const rates = priceLookup(options);
    const indexed = await indexSessionFiles(
        options.sessionDirectory,
        options.window === "all" ? undefined : scanStartMs,
    );
    const inScan = [...indexed.values()].filter((session) =>
        options.window === "all" || session.mtimeMs >= scanStartMs
    );
    const fileCalls = await mapPool(
        inScan,
        FOLD_CONCURRENCY,
        (session) => readSessionCallsMemoized(session, rates),
    );
    const calls: PricedCall[] = [];
    const priorCalls: PricedCall[] = [];
    const startMs = bounds.start.getTime();
    const endMs = bounds.end.getTime();
    const priorStartMs = priorRange?.start.getTime();
    const priorEndMs = priorRange?.end.getTime();
    for (const collected of fileCalls) {
        for (const call of collected) {
            const at = Date.parse(call.timestamp);
            if (Number.isNaN(at)) continue;
            if (at >= startMs && at <= endMs) calls.push(call);
            else if (
                priorStartMs !== undefined
                && priorEndMs !== undefined
                && at >= priorStartMs
                && at <= priorEndMs
            ) {
                priorCalls.push(call);
            }
        }
    }
    if (options.reviewLogPath !== undefined) {
        const reviewed = await readReviewLogCalls(
            options.reviewLogPath,
            bounds,
            priorRange,
            rates,
        );
        calls.push(...reviewed.current);
        priorCalls.push(...reviewed.prior);
    }
    if (options.workflowDirectory !== undefined) {
        const ran = await readWorkflowCalls(
            options.workflowDirectory,
            bounds,
            priorRange,
            rates,
        );
        calls.push(...ran.current);
        priorCalls.push(...ran.prior);
    }
    await indexMissingParents(indexed, options.sessionDirectory, calls.map((call) => call.sessionId));
    const totals = totalsFrom(calls);
    const prior = priorRange === undefined
        ? undefined
        : totalsFrom(priorCalls);
    const timeline = timelineFrom(calls, bounds.start, bounds.end);
    return {
        window: {
            id: options.window,
            start: bounds.start.toISOString(),
            end: bounds.end.toISOString(),
        },
        totals,
        ...(prior === undefined ? {} : { prior }),
        timeline: timeline.points,
        timelineBucket: timeline.bucket,
        models: modelRowsFrom(calls, totals.spend.combined),
        sessions: sessionRowsFrom(indexed, calls),
        hasEstimatedCalls: calls.some((call) => call.kind === "estimated"),
    };
}

export async function foldUsageSessionDetail(
    options: FoldUsageReportOptions & { readonly sessionId: string },
): Promise<UsageSessionDetail | undefined> {
    const report = await foldUsageReport(options);
    const session = report.sessions.find((row) => row.id === options.sessionId);
    if (session === undefined) return undefined;
    const now = options.now ?? new Date();
    const bounds = windowBounds(options.window, now);
    const rates = priceLookup(options);
    const priorRange = options.window === "all"
        ? undefined
        : priorBounds(options.window, now);
    const scanStartMs = priorRange?.start.getTime() ?? bounds.start.getTime();
    const indexed = await indexSessionFiles(
        options.sessionDirectory,
        options.window === "all" ? undefined : scanStartMs,
    );
    await indexMissingParents(
        indexed,
        options.sessionDirectory,
        report.sessions.map((row) => row.id),
    );
    const root = indexed.get(options.sessionId);
    if (root === undefined) return undefined;
    const startMs = bounds.start.getTime();
    const endMs = bounds.end.getTime();
    const inWindow = (collected: readonly PricedCall[]) => collected.filter((call) => {
        const at = Date.parse(call.timestamp);
        return !Number.isNaN(at) && at >= startMs && at <= endMs;
    });
    const ownCalls = inWindow(await readSessionCallsMemoized(root, rates));
    const workCalls = [...ownCalls];
    for (const id of descendantSessionIds(indexed, options.sessionId)) {
        const child = indexed.get(id);
        if (child === undefined) continue;
        workCalls.push(...inWindow(await readSessionCallsMemoized(child, rates)));
    }
    const workTotals = totalsFrom(workCalls);
    return {
        session,
        totals: workTotals,
        models: modelRowsFrom(workCalls, workTotals.spend.combined),
        children: report.sessions.filter((row) => row.parentId === options.sessionId),
        calls: ownCalls
            .map(callRowFrom)
            .sort((left, right) => left.timestamp < right.timestamp ? -1 : 1),
    };
}

export interface FoldUsageLifetimeOptions {
    readonly sessionDirectory: string;
    readonly sessionId: string;
    readonly includeSubagents: boolean;
    readonly cache?: UsageLifetimeCache;
}

// The open session's counters from its first recorded call. A missing file is not an error.
export async function foldUsageLifetime(
    options: FoldUsageLifetimeOptions,
): Promise<UsageLifetime | undefined> {
    if (!isUsageSessionId(options.sessionId)) return undefined;
    const path = join(options.sessionDirectory, `${options.sessionId}.jsonl`);
    let root: IndexedSession;
    try {
        root = await indexSessionPath(path, await stat(path));
    } catch {
        return undefined;
    }
    if (root.id !== options.sessionId) return undefined;
    const cache = options.cache ?? new UsageLifetimeCache();
    const targets: IndexedSession[] = [root];
    if (options.includeSubagents) {
        const indexed = await cache.sessionIndex(options.sessionDirectory);
        for (const id of descendantSessionIds(indexed, root.id)) {
            const child = indexed.get(id);
            if (child !== undefined) targets.push(child);
        }
    }
    // Cached relationships keep their ids and parents, never their old file facts.
    const fresh = await mapPool(targets, FOLD_CONCURRENCY, freshSessionFacts);
    const files = await mapPool(
        fresh.filter((session): session is IndexedSession => session !== undefined),
        FOLD_CONCURRENCY,
        (session) => cache.fileCounts(session),
    );
    let inputTokens = 0;
    let outputTokens = 0;
    let calls = 0;
    let compactions = 0;
    for (const file of files) {
        inputTokens += file.inputTokens;
        outputTokens += file.outputTokens;
        calls += file.calls;
        compactions += file.compactions;
    }
    return { inputTokens, outputTokens, calls, compactions };
}

async function freshSessionFacts(
    session: IndexedSession,
): Promise<IndexedSession | undefined> {
    try {
        const fileStat = await stat(session.path);
        return {
            ...session,
            size: fileStat.size,
            mtimeMs: fileStat.mtimeMs,
            updatedAt: fileStat.mtime.toISOString(),
        };
    } catch {
        return undefined;
    }
}

function descendantSessionIds(
    indexed: ReadonlyMap<string, IndexedSession>,
    rootId: string,
): string[] {
    const childrenOf = new Map<string, string[]>();
    for (const session of indexed.values()) {
        if (session.parentId === undefined) continue;
        const list = childrenOf.get(session.parentId) ?? [];
        list.push(session.id);
        childrenOf.set(session.parentId, list);
    }
    const found: string[] = [];
    const walk = (id: string) => {
        for (const child of childrenOf.get(id) ?? []) {
            found.push(child);
            walk(child);
        }
    };
    walk(rootId);
    return found;
}

function callRowFrom(call: PricedCall): UsageCallRow {
    return {
        timestamp: call.timestamp,
        sessionId: call.sessionId,
        provider: call.provider,
        model: call.model,
        kind: call.callKind,
        inputTokens: call.inputTokens,
        outputTokens: call.outputTokens,
        totalTokens: call.totalTokens,
        cost: call.cost,
        costKind: call.kind,
        tools: call.tools,
    };
}

function windowBounds(
    window: UsageWindowId,
    now: Date,
): { readonly start: Date; readonly end: Date } {
    const end = now;
    if (window === "all") {
        return { start: new Date(0), end };
    }
    const today = startOfLocalDay(now);
    if (window === "today") {
        return { start: today, end };
    }
    const days = window === "7d" ? 6 : 29;
    return {
        start: new Date(today.getTime() - days * 24 * 60 * 60 * 1000),
        end,
    };
}

function priorBounds(
    window: Exclude<UsageWindowId, "all">,
    now: Date,
): { readonly start: Date; readonly end: Date } {
    const current = windowBounds(window, now);
    const lengthMs = current.end.getTime() - current.start.getTime();
    return {
        start: new Date(current.start.getTime() - lengthMs),
        end: new Date(current.start.getTime() - 1),
    };
}

function startOfLocalDay(date: Date): Date {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

interface PriceLookup {
    price(provider: string, model: string, inputTokens: number): ModelPricing | undefined;
    /** Changes whenever a price the lookup can return changes, so priced calls are not reused stale. */
    readonly version: string;
}

/**
 * A provider's own catalog listing wins where it states prices, else the stored
 * models.dev listing from the same home.
 */
function priceLookup(options: {
    readonly catalogCacheDir?: string;
    readonly modelPricesPath?: string;
}): PriceLookup {
    const { catalogCacheDir, modelPricesPath } = options;
    const listings = new Map<string, ReadonlyMap<string, ModelPricing>>();
    return {
        version: JSON.stringify([
            modelPricesPath === undefined ? null : fileReadStamp(modelPricesPath) ?? null,
            catalogCacheDir === undefined ? null : catalogStamps(catalogCacheDir),
        ]),
        price(provider, model, inputTokens) {
            let listing = listings.get(provider);
            if (listing === undefined) {
                listing = catalogPrices(provider, catalogCacheDir);
                listings.set(provider, listing);
            }
            return listing.get(model) ?? (modelPricesPath === undefined
                ? undefined
                : listedPricing(provider, model, inputTokens, modelPricesPath));
        },
    };
}

function catalogStamps(cacheDir: string): readonly unknown[] {
    let names: readonly string[];
    try {
        names = readdirSync(cacheDir);
    } catch {
        return [];
    }
    return names
        .filter((name) => name.endsWith(".json"))
        .sort()
        .map((name) => [name, fileReadStamp(join(cacheDir, name)) ?? null]);
}

function catalogPrices(
    provider: string,
    cacheDir: string | undefined,
): ReadonlyMap<string, ModelPricing> {
    const prices = new Map<string, ModelPricing>();
    for (const model of effectiveCatalog(provider, cacheDir === undefined ? {} : { cacheDir }).models) {
        if (model.pricing !== undefined) prices.set(model.id, model.pricing);
    }
    return prices;
}

async function indexSessionFiles(
    directory: string,
    sinceMs?: number,
): Promise<Map<string, IndexedSession>> {
    const sessions = new Map<string, IndexedSession>();
    let names: readonly string[];
    try {
        names = await readdir(directory);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            return sessions;
        }
        throw error;
    }
    const paths = names
        .filter((value) => value.endsWith(".jsonl"))
        .map((name) => join(directory, name));
    const indexed = await mapPool(paths, FOLD_CONCURRENCY, async (path) => {
        try {
            const fileStat = await stat(path);
            if (sinceMs !== undefined && fileStat.mtimeMs < sinceMs) {
                return undefined;
            }
            return await indexSessionPath(path, fileStat);
        } catch {
            return undefined;
        }
    });
    for (const session of indexed) {
        if (session !== undefined) sessions.set(session.id, session);
    }
    forgetDeletedSessions(directory, new Set(paths));
    return sessions;
}

function forgetDeletedSessions(directory: string, listed: ReadonlySet<string>): void {
    for (const path of SESSION_INDEX_MEMO.keys()) {
        if (dirname(path) === directory && !listed.has(path)) SESSION_INDEX_MEMO.delete(path);
    }
}

// A rename writes only the name file, so its mtime is part of the key.
async function indexSessionPath(
    path: string,
    fileStat: { readonly mtimeMs: number; readonly mtime: Date; readonly size: number },
): Promise<IndexedSession> {
    const nameMtimeMs = await stat(sessionNamePath(path)).then(
        (nameStat) => nameStat.mtimeMs,
        () => -1,
    );
    const hit = SESSION_INDEX_MEMO.get(path);
    if (
        hit !== undefined
        && hit.session.size === fileStat.size
        && hit.session.mtimeMs === fileStat.mtimeMs
        && hit.nameMtimeMs === nameMtimeMs
    ) {
        return hit.session;
    }
    const session = await readIndexedSession(path, fileStat);
    SESSION_INDEX_MEMO.set(path, { nameMtimeMs, session });
    return session;
}

async function readIndexedSession(
    path: string,
    fileStat: { readonly mtimeMs: number; readonly mtime: Date; readonly size: number },
): Promise<IndexedSession> {
    const metadata = await readSessionIndexMetadata(path);
    const parentId = metadata.header.delegation?.parentId
        ?? metadata.header.parentId;
    return {
        id: metadata.header.id,
        path,
        header: metadata.header,
        title: (metadata.title ?? metadata.header.id).slice(0, 80),
        ...(parentId === undefined ? {} : { parentId }),
        mtimeMs: fileStat.mtimeMs,
        size: fileStat.size,
        updatedAt: fileStat.mtime.toISOString(),
    };
}

async function indexMissingParents(
    indexed: Map<string, IndexedSession>,
    directory: string,
    sessionIds: Iterable<string>,
): Promise<void> {
    const needed = new Set<string>(sessionIds);
    const pending = [...needed];
    while (pending.length > 0) {
        const id = pending.pop();
        if (id === undefined) continue;
        let session = indexed.get(id);
        if (session === undefined) {
            const path = join(directory, `${id}.jsonl`);
            try {
                const fileStat = await stat(path);
                session = await indexSessionPath(path, fileStat);
                indexed.set(session.id, session);
            } catch {
                continue;
            }
        }
        if (
            session.parentId !== undefined
            && !needed.has(session.parentId)
        ) {
            needed.add(session.parentId);
            pending.push(session.parentId);
        }
    }
}

async function mapPool<T, R>(
    items: readonly T[],
    limit: number,
    visit: (item: T) => Promise<R>,
): Promise<R[]> {
    if (items.length === 0) return [];
    const out: R[] = new Array(items.length);
    let next = 0;
    const worker = async () => {
        while (true) {
            const index = next;
            next += 1;
            if (index >= items.length) return;
            out[index] = await visit(items[index]!);
        }
    };
    await Promise.all(
        Array.from(
            { length: Math.min(limit, items.length) },
            () => worker(),
        ),
    );
    return out;
}

async function readSessionCallsMemoized(
    session: IndexedSession,
    rates: PriceLookup,
): Promise<readonly PricedCall[]> {
    const hit = FILE_CALL_MEMO.get(session.path);
    if (
        hit !== undefined
        && hit.size === session.size
        && hit.mtimeMs === session.mtimeMs
        && hit.prices === rates.version
    ) {
        return hit.calls;
    }
    const calls = await readSessionCalls(session, rates);
    FILE_CALL_MEMO.set(session.path, {
        size: session.size,
        mtimeMs: session.mtimeMs,
        prices: rates.version,
        calls,
    });
    return calls;
}

// Both readers select and parse records here so their billing categories cannot drift.
async function* sessionUsageEntries(
    session: IndexedSession,
): AsyncGenerator<SessionUsageEntry> {
    for await (const line of readUsageLines(session.path)) {
        let record: Record<string, unknown>;
        try {
            record = JSON.parse(line) as Record<string, unknown>;
        } catch {
            continue;
        }
        if (record.type === "compaction" || record.type === "session_ask") {
            const billed = billedRecord(record);
            const timestamp = typeof record.timestamp === "string"
                ? record.timestamp
                : session.updatedAt;
            if (record.type === "compaction") {
                yield {
                    kind: "compaction",
                    timestamp,
                    ...(billed === undefined ? {} : {
                        provider: billed.provider,
                        model: billed.model,
                        usage: billed.usage,
                    }),
                };
            } else if (billed !== undefined) {
                yield {
                    kind: "ask",
                    timestamp,
                    provider: billed.provider,
                    model: billed.model,
                    usage: billed.usage,
                };
            }
            continue;
        }
        if (record.type !== "message" && record.type !== "turn_start") continue;
        const message = record.message as Record<string, unknown> | undefined;
        if (message?.role !== "assistant") continue;
        const source = message.source as Record<string, unknown> | undefined;
        const usage = message.usage as ModelUsage | undefined;
        if (
            typeof source?.provider !== "string"
            || typeof source.model !== "string"
            || usage === undefined
            || typeof record.timestamp !== "string"
        ) {
            continue;
        }
        yield {
            kind: "turn",
            timestamp: record.timestamp,
            provider: source.provider,
            model: source.model,
            usage,
            content: message.content,
        };
    }
}

async function readSessionCalls(
    session: IndexedSession,
    rates: PriceLookup,
): Promise<PricedCall[]> {
    const calls: PricedCall[] = [];
    try {
        for await (const entry of sessionUsageEntries(session)) {
            if (
                entry.provider === undefined
                || entry.model === undefined
                || entry.usage === undefined
            ) continue;
            calls.push(priceCall(
                session.id,
                entry.timestamp,
                entry.provider,
                entry.model,
                entry.usage,
                rates,
                entry.kind,
                toolNames(entry.content),
            ));
        }
    } catch {
        return [];
    }
    return calls;
}

async function countSessionLifetime(
    session: IndexedSession,
): Promise<UsageLifetime> {
    let inputTokens = 0;
    let outputTokens = 0;
    let calls = 0;
    let compactions = 0;
    try {
        for await (const entry of sessionUsageEntries(session)) {
            if (entry.kind === "compaction") compactions += 1;
            if (entry.usage === undefined) continue;
            inputTokens += numeric(entry.usage.inputTokens);
            outputTokens += numeric(entry.usage.outputTokens);
            calls += 1;
        }
    } catch {
        return { inputTokens: 0, outputTokens: 0, calls: 0, compactions: 0 };
    }
    return { inputTokens, outputTokens, calls, compactions };
}

function priceCall(
    sessionId: string,
    timestamp: string,
    provider: string,
    model: string,
    usage: ModelUsage,
    rates: PriceLookup,
    callKind: UsageCallKind = "turn",
    tools: readonly string[] = [],
): PricedCall {
    const inputTokens = numeric(usage.inputTokens);
    const outputTokens = numeric(usage.outputTokens);
    const cachedInputTokens = numeric(usage.cachedInputTokens);
    const cacheWriteInputTokens = numeric(usage.cacheWriteInputTokens);
    const totalTokens = numeric(usage.totalTokens);
    const price = priceModelCall(usage, rates.price(provider, model, inputTokens));
    return {
        timestamp,
        sessionId,
        provider,
        model,
        inputTokens,
        outputTokens,
        cachedInputTokens,
        cacheWriteInputTokens,
        totalTokens,
        callKind,
        tools,
        kind: price.kind,
        cost: price.usd,
    };
}

function numeric(value: unknown): number {
    return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function totalsFrom(calls: readonly PricedCall[]): UsageTotals {
    let reported = 0;
    let estimated = 0;
    let unpricedCalls = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    let cachedInputTokens = 0;
    let cacheWriteInputTokens = 0;
    let totalTokens = 0;
    for (const call of calls) {
        if (call.kind === "reported") reported += call.cost;
        else if (call.kind === "estimated") estimated += call.cost;
        else unpricedCalls += 1;
        inputTokens += call.inputTokens;
        outputTokens += call.outputTokens;
        cachedInputTokens += call.cachedInputTokens;
        cacheWriteInputTokens += call.cacheWriteInputTokens;
        totalTokens += call.totalTokens;
    }
    const combined = reported + estimated;
    return {
        spend: { reported, estimated, combined, unpricedCalls },
        calls: calls.length,
        inputTokens,
        outputTokens,
        cachedInputTokens,
        cacheWriteInputTokens,
        totalTokens,
        cacheHitRatio: inputTokens === 0 ? 0 : cachedInputTokens / inputTokens,
        blendedPerMillion: totalTokens === 0
            ? undefined
            : combined / totalTokens * 1e6,
    };
}

function localDayKey(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_BUCKET_MAX_DAYS = 31;
const WEEK_BUCKET_MAX_DAYS = 31 * 7;

/** Day counts use civil days so a DST shift never changes a bucket boundary. */
function civilDayIndex(date: Date): number {
    return Math.floor(Date.UTC(
        date.getFullYear(),
        date.getMonth(),
        date.getDate(),
    ) / DAY_MS);
}

function addLocalDays(date: Date, days: number): Date {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

function startOfLocalWeek(date: Date): Date {
    const day = startOfLocalDay(date);
    const offset = (day.getDay() + 6) % 7;
    return addLocalDays(day, -offset);
}

function startOfLocalMonth(date: Date): Date {
    return new Date(date.getFullYear(), date.getMonth(), 1);
}

function addLocalMonths(date: Date, months: number): Date {
    return new Date(date.getFullYear(), date.getMonth() + months, 1);
}

/** At most 31 daily points, then at most about 31 weekly points, then months. */
export function chooseTimelineBucket(spanDays: number): UsageTimelineBucket {
    if (spanDays <= DAY_BUCKET_MAX_DAYS) return "day";
    if (spanDays <= WEEK_BUCKET_MAX_DAYS) return "week";
    return "month";
}

interface TimelineBucketRange {
    readonly start: Date;
    readonly end: Date;
    readonly startDay: number;
    readonly endDay: number;
}

function bucketRange(start: Date, end: Date): TimelineBucketRange {
    return {
        start,
        end,
        startDay: civilDayIndex(start),
        endDay: civilDayIndex(end),
    };
}

function timelineBuckets(
    bucket: UsageTimelineBucket,
    firstDay: Date,
    lastDay: Date,
): TimelineBucketRange[] {
    const last = civilDayIndex(lastDay);
    const ranges: TimelineBucketRange[] = [];
    if (bucket === "day") {
        for (
            let day = firstDay;
            civilDayIndex(day) <= last;
            day = addLocalDays(day, 1)
        ) {
            ranges.push(bucketRange(day, day));
        }
        return ranges;
    }
    if (bucket === "week") {
        for (
            let monday = startOfLocalWeek(firstDay);
            civilDayIndex(monday) <= last;
            monday = addLocalDays(monday, 7)
        ) {
            const sunday = addLocalDays(monday, 6);
            ranges.push(bucketRange(
                monday,
                civilDayIndex(sunday) > last ? lastDay : sunday,
            ));
        }
        return ranges;
    }
    for (
        let month = startOfLocalMonth(firstDay);
        civilDayIndex(month) <= last;
    ) {
        const next = addLocalMonths(month, 1);
        const monthEnd = addLocalDays(next, -1);
        ranges.push(bucketRange(
            month,
            civilDayIndex(monthEnd) > last ? lastDay : monthEnd,
        ));
        month = next;
    }
    return ranges;
}

function bucketIndexAt(
    ranges: readonly TimelineBucketRange[],
    day: number,
): number {
    let low = 0;
    let high = ranges.length - 1;
    while (low <= high) {
        const mid = (low + high) >> 1;
        const range = ranges[mid]!;
        if (day < range.startDay) high = mid - 1;
        else if (day > range.endDay) low = mid + 1;
        else return mid;
    }
    return -1;
}

function earliestCallDay(calls: readonly PricedCall[]): Date | undefined {
    let earliest: number | undefined;
    for (const call of calls) {
        const at = Date.parse(call.timestamp);
        if (Number.isNaN(at)) continue;
        if (earliest === undefined || at < earliest) earliest = at;
    }
    return earliest === undefined
        ? undefined
        : startOfLocalDay(new Date(earliest));
}

function timelineFrom(
    calls: readonly PricedCall[],
    start: Date,
    end: Date,
): {
    readonly bucket: UsageTimelineBucket;
    readonly points: UsageTimelinePoint[];
} {
    const endDay = startOfLocalDay(end);
    const first = start.getTime() === 0
        ? earliestCallDay(calls)
        : startOfLocalDay(start);
    if (first === undefined) return { bucket: "day", points: [] };
    const firstDay = civilDayIndex(first) <= civilDayIndex(endDay)
        ? first
        : endDay;
    const spanDays = civilDayIndex(endDay) - civilDayIndex(firstDay) + 1;
    const bucket = chooseTimelineBucket(spanDays);
    const ranges = timelineBuckets(bucket, firstDay, endDay);
    const models = ranges.map(() =>
        new Map<string, { spend: number; tokens: number }>()
    );
    for (const call of calls) {
        const at = Date.parse(call.timestamp);
        if (Number.isNaN(at)) continue;
        const index = bucketIndexAt(ranges, civilDayIndex(new Date(at)));
        if (index < 0) continue;
        const key = `${call.provider}/${call.model}`;
        const bucketModels = models[index]!;
        const prior = bucketModels.get(key) ?? { spend: 0, tokens: 0 };
        prior.spend += call.cost;
        prior.tokens += call.inputTokens + call.outputTokens;
        bucketModels.set(key, prior);
    }
    return {
        bucket,
        points: ranges.map((range, index) => {
            const byModel = [...models[index]!.entries()]
                .map(([id, amount]) => {
                    const slash = id.indexOf("/");
                    return {
                        provider: id.slice(0, slash),
                        model: id.slice(slash + 1),
                        spend: amount.spend,
                        tokens: amount.tokens,
                    };
                })
                .sort((left, right) => right.spend - left.spend);
            return {
                start: localDayKey(range.start),
                end: localDayKey(range.end),
                spend: byModel.reduce((sum, row) => sum + row.spend, 0),
                tokens: byModel.reduce((sum, row) => sum + row.tokens, 0),
                byModel,
            };
        }),
    };
}

function modelRowsFrom(
    calls: readonly PricedCall[],
    combinedSpend: number,
): UsageModelRow[] {
    const byModel = new Map<string, {
        provider: string;
        model: string;
        calls: number;
        inputTokens: number;
        outputTokens: number;
        cachedInputTokens: number;
        cacheWriteInputTokens: number;
        spend: number;
        reported: boolean;
        estimated: boolean;
        unpriced: boolean;
        tools: Map<string, number>;
    }>();
    for (const call of calls) {
        const key = `${call.provider}/${call.model}`;
        const prior = byModel.get(key) ?? {
            provider: call.provider,
            model: call.model,
            calls: 0,
            inputTokens: 0,
            outputTokens: 0,
            cachedInputTokens: 0,
            cacheWriteInputTokens: 0,
            spend: 0,
            reported: false,
            estimated: false,
            unpriced: false,
            tools: new Map<string, number>(),
        };
        prior.calls += 1;
        prior.inputTokens += call.inputTokens;
        prior.outputTokens += call.outputTokens;
        prior.cachedInputTokens += call.cachedInputTokens;
        prior.cacheWriteInputTokens += call.cacheWriteInputTokens;
        prior.spend += call.cost;
        if (call.kind === "reported") prior.reported = true;
        else if (call.kind === "estimated") prior.estimated = true;
        else prior.unpriced = true;
        for (const name of call.tools) {
            prior.tools.set(name, (prior.tools.get(name) ?? 0) + 1);
        }
        byModel.set(key, prior);
    }
    return [...byModel.values()]
        .map((row) => ({
            provider: row.provider,
            model: row.model,
            calls: row.calls,
            inputTokens: row.inputTokens,
            outputTokens: row.outputTokens,
            cachedInputTokens: row.cachedInputTokens,
            cacheWriteInputTokens: row.cacheWriteInputTokens,
            spend: row.spend,
            share: combinedSpend === 0 ? 0 : row.spend / combinedSpend,
            kind: costKind(row.reported, row.estimated, row.unpriced),
            tools: toolCounts(row.tools),
        }))
        .sort((left, right) => right.spend - left.spend);
}

function costKind(
    reported: boolean,
    estimated: boolean,
    unpriced: boolean,
): UsageCostKind {
    if (!reported && !estimated) return "unpriced";
    if (unpriced || (reported && estimated)) return "mixed";
    return reported ? "reported" : "estimated";
}

function sessionRowsFrom(
    indexed: ReadonlyMap<string, IndexedSession>,
    calls: readonly PricedCall[],
): UsageSessionRow[] {
    const own = new Map<string, {
        spend: number;
        calls: number;
        inputTokens: number;
        outputTokens: number;
        totalTokens: number;
        reported: boolean;
        estimated: boolean;
        unpriced: boolean;
        updatedAt: string;
        models: Set<string>;
    }>();
    for (const call of calls) {
        const prior = own.get(call.sessionId) ?? {
            spend: 0,
            calls: 0,
            inputTokens: 0,
            outputTokens: 0,
            totalTokens: 0,
            reported: false,
            estimated: false,
            unpriced: false,
            updatedAt: call.timestamp,
            models: new Set<string>(),
        };
        prior.spend += call.cost;
        prior.calls += 1;
        prior.inputTokens += call.inputTokens;
        prior.outputTokens += call.outputTokens;
        prior.totalTokens += call.totalTokens;
        if (call.kind === "reported") prior.reported = true;
        else if (call.kind === "estimated") prior.estimated = true;
        else prior.unpriced = true;
        if (call.timestamp > prior.updatedAt) prior.updatedAt = call.timestamp;
        prior.models.add(`${call.provider}/${call.model}`);
        own.set(call.sessionId, prior);
    }
    const childrenOf = new Map<string, string[]>();
    for (const session of indexed.values()) {
        if (session.parentId === undefined) continue;
        const list = childrenOf.get(session.parentId) ?? [];
        list.push(session.id);
        childrenOf.set(session.parentId, list);
    }
    const combinedCache = new Map<string, number>();
    const combinedOf = (id: string, visiting: Set<string>): number => {
        const cached = combinedCache.get(id);
        if (cached !== undefined) return cached;
        if (visiting.has(id)) return own.get(id)?.spend ?? 0;
        visiting.add(id);
        let total = own.get(id)?.spend ?? 0;
        for (const child of childrenOf.get(id) ?? []) {
            total += combinedOf(child, visiting);
        }
        visiting.delete(id);
        combinedCache.set(id, total);
        return total;
    };
    const flagsCache = new Map<string, {
        reported: boolean;
        estimated: boolean;
        unpriced: boolean;
    }>();
    const flagsOf = (id: string, visiting: Set<string>) => {
        const cached = flagsCache.get(id);
        if (cached !== undefined) return cached;
        const stats = own.get(id);
        const flags = {
            reported: stats?.reported ?? false,
            estimated: stats?.estimated ?? false,
            unpriced: stats?.unpriced ?? false,
        };
        if (visiting.has(id)) return flags;
        visiting.add(id);
        for (const child of childrenOf.get(id) ?? []) {
            const childFlags = flagsOf(child, visiting);
            flags.reported = flags.reported || childFlags.reported;
            flags.estimated = flags.estimated || childFlags.estimated;
            flags.unpriced = flags.unpriced || childFlags.unpriced;
        }
        visiting.delete(id);
        flagsCache.set(id, flags);
        return flags;
    };
    const ids = new Set<string>(own.keys());
    for (const id of [...ids]) {
        let parentId = indexed.get(id)?.parentId;
        while (parentId !== undefined) {
            ids.add(parentId);
            parentId = indexed.get(parentId)?.parentId;
        }
    }
    const rows: UsageSessionRow[] = [];
    for (const id of ids) {
        const session = indexed.get(id);
        if (session === undefined) continue;
        const stats = own.get(id);
        const combined = combinedOf(id, new Set());
        const ownSpend = stats?.spend ?? 0;
        if (combined === 0 && (stats?.calls ?? 0) === 0) continue;
        const flags = flagsOf(id, new Set());
        rows.push({
            id,
            title: session.title,
            workspace: session.header.cwd,
            workspaceLabel: basename(session.header.cwd),
            ...(session.parentId === undefined ? {} : { parentId: session.parentId }),
            kind: sessionIsSubagent(session.header) ? "subagent" : "interactive",
            calls: stats?.calls ?? 0,
            inputTokens: stats?.inputTokens ?? 0,
            outputTokens: stats?.outputTokens ?? 0,
            totalTokens: stats?.totalTokens ?? 0,
            own: ownSpend,
            children: combined - ownSpend,
            combined,
            costKind: costKind(flags.reported, flags.estimated, flags.unpriced),
            updatedAt: stats?.updatedAt ?? session.updatedAt,
            models: [...(stats?.models ?? [])],
        });
    }
    rows.sort((left, right) => {
        if (right.combined !== left.combined) {
            return right.combined - left.combined;
        }
        return right.updatedAt < left.updatedAt
            ? -1
            : right.updatedAt > left.updatedAt ? 1 : 0;
    });
    return rows;
}

function toolNames(content: unknown): readonly string[] {
    if (!Array.isArray(content)) return [];
    const names: string[] = [];
    for (const block of content) {
        if (
            block !== null
            && typeof block === "object"
            && (block as { type?: unknown }).type === "tool_call"
            && typeof (block as { name?: unknown }).name === "string"
        ) {
            const call = block as ToolCallContent;
            names.push(realToolCall({ ...call, input: call.input ?? {} }).name);
        }
    }
    return names;
}

function toolCounts(counts: ReadonlyMap<string, number>): UsageToolCount[] {
    return [...counts.entries()]
        .map(([name, calls]) => ({ name, calls }))
        .sort((left, right) => right.calls - left.calls || left.name.localeCompare(right.name));
}

function billedRecord(
    record: Record<string, unknown>,
): { provider: string; model: string; usage: ModelUsage } | undefined {
    const billed = record.billed as Record<string, unknown> | undefined;
    if (billed === undefined || typeof billed !== "object" || billed === null) {
        return undefined;
    }
    if (typeof billed.provider !== "string" || typeof billed.model !== "string") {
        return undefined;
    }
    const usage = billed.usage as ModelUsage | undefined;
    if (usage === undefined) return undefined;
    return { provider: billed.provider, model: billed.model, usage };
}

async function readReviewLogCalls(
    path: string,
    current: { readonly start: Date; readonly end: Date },
    prior: { readonly start: Date; readonly end: Date } | undefined,
    rates: PriceLookup,
): Promise<{ current: PricedCall[]; prior: PricedCall[] }> {
    const currentCalls: PricedCall[] = [];
    const priorCalls: PricedCall[] = [];
    const startMs = current.start.getTime();
    const endMs = current.end.getTime();
    const priorStartMs = prior?.start.getTime();
    const priorEndMs = prior?.end.getTime();
    for (const call of await reviewLogCallsMemoized(path, rates)) {
        const at = Date.parse(call.timestamp);
        if (at >= startMs && at <= endMs) currentCalls.push(call);
        else if (
            priorStartMs !== undefined
            && priorEndMs !== undefined
            && at >= priorStartMs
            && at <= priorEndMs
        ) {
            priorCalls.push(call);
        }
    }
    return { current: currentCalls, prior: priorCalls };
}

// The review log is append-only, so a later read parses only the bytes added since.
async function reviewLogCallsMemoized(
    path: string,
    rates: PriceLookup,
): Promise<readonly PricedCall[]> {
    let fileStat: { readonly ino: number; readonly size: number };
    try {
        fileStat = await stat(path);
    } catch {
        return [];
    }
    const hit = REVIEW_LOG_MEMO;
    const reusable = hit !== undefined
        && hit.path === path
        && hit.ino === fileStat.ino
        && hit.prices === rates.version
        && hit.offset <= fileStat.size;
    const base = reusable ? hit : { path, ino: fileStat.ino, prices: rates.version, offset: 0, calls: [] };
    if (base.offset === fileStat.size) return base.calls;
    const added: PricedCall[] = [];
    let offset = base.offset;
    try {
        for await (const line of fileLines(path, base.offset)) {
            if (!line.complete) break;
            offset = line.next;
            if (!line.bytes.includes(TOOL_REVIEW)) continue;
            const call = reviewCallFrom(decodeLine(line.bytes), rates);
            if (call !== undefined) added.push(call);
        }
    } catch {
        return base.calls;
    }
    const calls = added.length === 0 ? base.calls : base.calls.concat(added);
    REVIEW_LOG_MEMO = { ...base, offset, calls };
    return calls;
}

function reviewCallFrom(line: string, rates: PriceLookup): PricedCall | undefined {
    let record: Record<string, unknown>;
    try {
        record = JSON.parse(line) as Record<string, unknown>;
    } catch {
        return undefined;
    }
    if (record.type !== "tool_review") return undefined;
    const usage = record.usage as ModelUsage | undefined;
    if (
        usage === undefined
        || typeof record.model !== "string"
        || typeof record.timestamp !== "string"
        || Number.isNaN(Date.parse(record.timestamp))
    ) {
        return undefined;
    }
    const provider = typeof record.provider === "string"
        ? record.provider
        : "unknown";
    const sessionId = typeof record.sessionId === "string"
        ? record.sessionId
        : "";
    return priceCall(
        sessionId,
        record.timestamp,
        provider,
        record.model,
        usage,
        rates,
        "reviewer",
        [],
    );
}

async function readWorkflowCalls(
    workflowDirectory: string,
    current: { readonly start: Date; readonly end: Date },
    prior: { readonly start: Date; readonly end: Date } | undefined,
    rates: PriceLookup,
): Promise<{ current: PricedCall[]; prior: PricedCall[] }> {
    const currentCalls: PricedCall[] = [];
    const priorCalls: PricedCall[] = [];
    const earliestMs = prior?.start.getTime() ?? current.start.getTime();
    let names: string[];
    try {
        names = await readdir(workflowDirectory);
    } catch {
        return { current: [], prior: [] };
    }
    for (const name of names) {
        if (!/^wf_[0-9a-f]{16}$/.test(name)) continue;
        const runDir = join(workflowDirectory, name);
        try {
            // A run last written before the window has no calls inside it.
            const written = await stat(join(runDir, "spans.ndjson"));
            if (written.mtimeMs < earliestMs) continue;
            for (const span of readWorkflowSpans(runDir)) {
                const call = workflowCall(span, rates);
                if (call === undefined) continue;
                const at = Date.parse(call.timestamp);
                if (at >= current.start.getTime() && at <= current.end.getTime()) {
                    currentCalls.push(call);
                } else if (
                    prior !== undefined
                    && at >= prior.start.getTime()
                    && at <= prior.end.getTime()
                ) {
                    priorCalls.push(call);
                }
            }
        } catch {
            continue;
        }
    }
    return { current: currentCalls, prior: priorCalls };
}

function workflowCall(
    span: WorkflowSpan,
    rates: PriceLookup,
): PricedCall | undefined {
    const attributes = span.attributes;
    const model = attributes["llm.model_name"];
    // Usage arrives on the end line, so an open span has nothing to count.
    if (
        attributes["openinference.span.kind"] !== "LLM"
        || typeof model !== "string"
        || span.end_time === undefined
        || typeof attributes["llm.token_count.total"] !== "number"
    ) {
        return undefined;
    }
    const inputTokens = numeric(attributes["llm.token_count.prompt"]);
    const outputTokens = numeric(attributes["llm.token_count.completion"]);
    const cost = attributes["llm.cost.total"];
    const usage: ModelUsage = {
        inputTokens,
        outputTokens,
        cachedInputTokens: numeric(
            attributes["llm.token_count.prompt_details.cache_read"],
        ),
        ...(typeof attributes["llm.token_count.prompt_details.cache_write"] === "number"
            ? {
                cacheWriteInputTokens: numeric(
                    attributes["llm.token_count.prompt_details.cache_write"],
                ),
            }
            : {}),
        reasoningTokens: 0,
        totalTokens: numeric(attributes["llm.token_count.total"]),
        ...(typeof cost === "number" ? { cost } : {}),
    };
    const provider = attributes["llm.provider"];
    return priceCall(
        "",
        span.end_time,
        typeof provider === "string" ? provider : "unknown",
        model,
        usage,
        rates,
        "workflow",
    );
}
