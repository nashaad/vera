import type { AgentRegistry } from "../agent-registry.ts";
import type {
    ModelTurnSettings,
    ReviewerModelDefault,
    SubagentModelDefault,
} from "../../engine/model-settings.ts";
import type { SubagentPoolPolicy } from "../../engine/subagent.ts";
import type { PooledModel } from "../../model/catalog-view.ts";
import type { SuggestedModel } from "../../model/supported-models.ts";
import type { ProviderCatalogState } from "../../providers/catalog-state.ts";
import { loopStateOf } from "./helpers.ts";
import {
    modelSettingsForSession,
    readReviewer,
    readSessionContextInputs,
    sessionContextArgs,
    subagentDefault,
    subagentWindowSettings,
    type SessionContextInputs,
} from "./settings.ts";
import type { RegisteredAgentEntry } from "./support.ts";

/**
 * The registry-wide config inputs of a pushed worker state, as JSON. Compared
 * as a string so a change in any of them reaches the live workers.
 */
function sharedPushedInputs(reg: AgentRegistry): string {
    return JSON.stringify({
        overrides: reg.options.configuredOverrides?.() ?? null,
        providerCatalogs: reg.options.providerCatalogs?.() ?? null,
        refreshableProviders: reg.options.refreshableProviders?.() ?? null,
        reviewer: readReviewer(reg) ?? null,
        turnPolicy: reg.options.readConfiguredTurnPolicy?.() ?? null,
        promptContributionOrder: reg.options.promptContributionOrder ?? null,
        modelFallback: reg.options.modelFallback ?? null,
    });
}

/**
 * The reads that depend only on a workspace, cached for one push. Sessions
 * sharing a workspace share the pool, policy and subagent default.
 */
interface PushedKeyInputs {
    readonly context: SessionContextInputs;
    readonly pools: Map<string, readonly PooledModel[] | null>;
    readonly policies: Map<string, SubagentPoolPolicy | null>;
    readonly defaults: Map<string, SubagentModelDefault>;
}

function createKeyInputs(reg: AgentRegistry): PushedKeyInputs {
    return {
        context: readSessionContextInputs(reg),
        pools: new Map(),
        policies: new Map(),
        defaults: new Map(),
    };
}

function poolFor(
    reg: AgentRegistry,
    inputs: PushedKeyInputs,
    cwd: string,
): readonly PooledModel[] | undefined {
    const cached = inputs.pools.get(cwd);
    if (cached !== undefined) return cached ?? undefined;
    const read = reg.options.readPool?.(cwd);
    inputs.pools.set(cwd, read ?? null);
    return read;
}

function policyFor(
    reg: AgentRegistry,
    inputs: PushedKeyInputs,
    cwd: string,
): SubagentPoolPolicy | undefined {
    const cached = inputs.policies.get(cwd);
    if (cached !== undefined) return cached ?? undefined;
    const read = reg.options.readPolicy?.(cwd);
    inputs.policies.set(cwd, read ?? null);
    return read;
}

function subagentDefaultFor(
    reg: AgentRegistry,
    inputs: PushedKeyInputs,
    cwd: string,
): SubagentModelDefault {
    const cached = inputs.defaults.get(cwd);
    if (cached !== undefined) return cached;
    const resolved = subagentDefault(reg, cwd, policyFor(reg, inputs, cwd));
    inputs.defaults.set(cwd, resolved);
    return resolved;
}

/** The per-session config inputs of a pushed worker state, as JSON. */
function sessionPushedInputs(
    reg: AgentRegistry,
    entry: RegisteredAgentEntry,
    inputs: PushedKeyInputs,
): string {
    const cwd = entry.store.header.cwd;
    const context = sessionContextArgs(reg, entry, inputs.context);
    return JSON.stringify({
        // A session that names no provider uses the registry default.
        provider: entry.modelSettings.provider ?? reg.defaultProvider,
        settings: entry.modelSettings,
        requestedReasoningEffort: entry.requestedReasoningEffort ?? null,
        contextLimit: context.contextLimit ?? null,
        // A coordinator's pushed state also carries the global limit when a
        // spawned child derives its window from it.
        subagentContextLimit: inputs.context.contextLimit ?? null,
        configured: context.configured ?? null,
        pool: poolFor(reg, inputs, cwd) ?? null,
        policy: policyFor(reg, inputs, cwd) ?? null,
        subagentDefault: subagentDefaultFor(reg, inputs, cwd),
    });
}

export function pushedStateKey(
    reg: AgentRegistry,
    entry: RegisteredAgentEntry,
    shared = sharedPushedInputs(reg),
    inputs: PushedKeyInputs = createKeyInputs(reg),
): string {
    return `${shared}\n${sessionPushedInputs(reg, entry, inputs)}`;
}

/** The key inputs plus the registry-wide settings inputs, held for one push. */
interface PushSnapshot extends PushedKeyInputs {
    readonly shared: string;
    readonly models: readonly SuggestedModel[];
    readonly reviewer: ReviewerModelDefault;
    readonly refreshableProviders: readonly string[] | undefined;
    readonly providerCatalogs: readonly ProviderCatalogState[] | undefined;
    readonly settings: Map<string, ModelTurnSettings>;
}

function createSnapshot(reg: AgentRegistry): PushSnapshot {
    return {
        ...createKeyInputs(reg),
        shared: sharedPushedInputs(reg),
        // Read once so every session in this push resolves against one snapshot.
        models: reg.modelsForClient(),
        reviewer: reg.reviewerDefault(),
        refreshableProviders: reg.options.refreshableProviders?.(),
        providerCatalogs: reg.options.providerCatalogs?.(),
        settings: new Map(),
    };
}

/**
 * The settings one session resolves during a push. Sessions with the same
 * inputs share one resolution: the catalog work is identical for each of them.
 */
function settingsFor(
    reg: AgentRegistry,
    snapshot: PushSnapshot,
    entry: RegisteredAgentEntry,
): ModelTurnSettings {
    const cwd = entry.store.header.cwd;
    const subagent = subagentDefaultFor(reg, snapshot, cwd);
    const context = sessionContextArgs(reg, entry, snapshot.context);
    const key = JSON.stringify([
        entry.modelSettings,
        entry.modelSettings.provider ?? reg.defaultProvider,
        entry.requestedReasoningEffort ?? null,
        context.contextLimit ?? null,
        context.configured ?? null,
        cwd,
        subagent,
    ]);
    const cached = snapshot.settings.get(key);
    if (cached !== undefined) return cached;
    const resolved = modelSettingsForSession(reg, entry, {
        context: snapshot.context,
        models: snapshot.models,
        reviewer: snapshot.reviewer,
        pool: poolFor(reg, snapshot, cwd) ?? [],
        subagentDefault: subagent,
        ...(snapshot.refreshableProviders === undefined
            ? {}
            : { refreshableProviders: snapshot.refreshableProviders }),
        ...(snapshot.providerCatalogs === undefined
            ? {}
            : { providerCatalogs: snapshot.providerCatalogs }),
    });
    snapshot.settings.set(key, resolved);
    return resolved;
}

/**
 * Rebuilds each live worker's state and pushes it only when the config inputs
 * behind that state changed. The registry-wide inputs are read once per push,
 * and a session's model settings are resolved once and reused for the state
 * and the subagent window it derives.
 */
export function pushChangedWorkerState(reg: AgentRegistry): void {
    const snapshot = createSnapshot(reg);
    for (const entry of reg.agents.values()) {
        const worker = entry.worker;
        if (worker === undefined || entry.loopServices === undefined) continue;
        const key = pushedStateKey(reg, entry, snapshot.shared, snapshot);
        if (entry.pushedStateKey === key) continue;
        entry.pushedStateKey = key;
        const modelSettings = settingsFor(reg, snapshot, entry);
        worker.pushState(loopStateOf(entry.loopServices, {
            modelSettings,
            subagentWindowSettings: subagentWindowSettings(
                reg,
                modelSettings,
                snapshot.context.contextLimit,
            ),
        }));
    }
}
