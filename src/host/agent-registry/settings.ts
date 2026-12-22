import type { HostOverrideSettingsPatch } from "../tool-settings-request.ts";
import { DEFAULT_COORDINATOR_CONTEXT_LIMIT, isVeraProviderId } from "../../config.ts";
import { offerableTools } from "../../tools/execute.ts";
import { onDemandRefusal } from "../../tools/on-demand.ts";
import { modelSelectionCleared, type HostModelCatalogSettings } from "../model-catalog-settings.ts";
import type { PoolAdmissionVerdict } from "../../engine/events.ts";
import { isModelReasoningEffort, publishedReasoningLevels, startingReasoningEffort, type ModelSettingsPatch, type ModelTurnSettings, type ReviewerModelDefault, type ReviewerSettingsPatch, type SubagentModelDefault } from "../../engine/model-settings.ts";
import type { ToolReviewerSettings } from "../../engine/reviewer.ts";
import { admittedEffortIds, type PooledModel } from "../../model/catalog-view.ts";
import { isSessionOnlyEffort } from "../../model/effort-ladder.ts";
import type { ProviderCatalogState } from "../../providers/catalog-state.ts";
import type { SubagentPoolPolicy } from "../../engine/subagent.ts";
import { inferReasoningSelection } from "../../model/reasoning-effort.ts";
import type { SuggestedModel } from "../../model/suggested-model.ts";
import { catalogRefreshRefusal, isCatalogRefreshRefusal, type CatalogRefreshRefusal } from "../catalog-refresh-refusal.ts";
import type { ModelReasoningEffort } from "../../model/types.ts";
import { readSessionHeader, type SessionSettingOrigin, type SessionStore } from "../../store/session-store.ts";
import { readSessionProjectRole, type SessionProjectRole } from "../../store/session-metadata.ts";
import type { ToolOutput } from "../../tools/types.ts";
import { delegationAllows, reviewerDefaultOf, effortLevelsUnknown, settingsForClient, subagentDefaultOf, supportedModelSettings } from "./helpers.ts";
import { samePair, type AgentRegistryOptions, type RegisteredAgentEntry } from "./support.ts";
import type { AgentRegistry } from "../agent-registry.ts";
import { OVERRIDE_KEYS, type ConfiguredOverrides, type OverrideKey } from "../../engine/override-rows.ts";

/** A patch that returns every lever to its shipped default. */
function clearedOverrides(): HostOverrideSettingsPatch {
    const cleared: Record<OverrideKey, null> = {} as Record<OverrideKey, null>;
    for (const key of OVERRIDE_KEYS) {
        cleared[key] = null;
    }
    return cleared;
}

/** The configured overrides carrying a coordinator's ceiling, for a row-based read. */
function overridesWithContextLimit(
    configured: ConfiguredOverrides | undefined,
    contextLimit: number | undefined,
): ConfiguredOverrides {
    const { contextLimit: _previous, ...rest } = configured ?? {};
    return contextLimit === undefined ? rest : { ...rest, contextLimit };
}

export interface SessionContextInputs {
    readonly configured: ConfiguredOverrides | undefined;
    readonly contextLimit: number | undefined;
    readonly coordinatorContextLimit: number | undefined;
}

/** One read of the registry-wide context levers, for a caller resolving many sessions. */
export function readSessionContextInputs(reg: AgentRegistry): SessionContextInputs {
    return {
        configured: reg.options.configuredOverrides?.(),
        contextLimit: reg.options.contextLimit?.(),
        coordinatorContextLimit: reg.options.coordinatorContextLimit?.(),
    };
}

/**
 * The context ceiling one role resolves with. A project coordinator reads
 * `projects.coordinator_context_limit` (default 400000) and never the global
 * `context_limit`; every other session reads the global pair. The configured
 * overrides stay global so the Overrides screen shows and writes the global
 * key; `contextScope` tells a caller which ceiling it is displaying.
 */
export function contextArgsForRole(
    reg: AgentRegistry,
    projectRole: SessionProjectRole | undefined,
    inputs: SessionContextInputs = readSessionContextInputs(reg),
): {
    readonly contextLimit: number | undefined;
    /** The key's own value, absent while Auto is in effect. */
    readonly contextConfigured: number | undefined;
    readonly configured: ConfiguredOverrides | undefined;
    readonly contextScope: "coordinator" | "global";
} {
    if (projectRole !== "coordinator") {
        return {
            contextLimit: inputs.contextLimit,
            contextConfigured: inputs.contextLimit,
            configured: inputs.configured,
            contextScope: "global",
        };
    }
    return {
        contextLimit: inputs.coordinatorContextLimit ?? DEFAULT_COORDINATOR_CONTEXT_LIMIT,
        contextConfigured: inputs.coordinatorContextLimit,
        configured: inputs.configured,
        contextScope: "coordinator",
    };
}

/** The context ceiling and configured overrides one session resolves with. */
export function sessionContextArgs(
    reg: AgentRegistry,
    entry: RegisteredAgentEntry,
    inputs: SessionContextInputs = readSessionContextInputs(reg),
): ReturnType<typeof contextArgsForRole> {
    return contextArgsForRole(reg, entry.projectRole, inputs);
}

/**
 * The role the projects record gives a session. Undefined when the projects
 * extension is unavailable or the session belongs to no project.
 */
export interface ProjectRoleLookup {
    readonly role?: SessionProjectRole;
    /** False when the projects extension could not answer, so the result is not final. */
    readonly definitive: boolean;
}

export async function readProjectRole(
    reg: AgentRegistry,
    sessionId: string,
): Promise<ProjectRoleLookup> {
    const request = reg.options.projectRequest;
    if (request === undefined) return { definitive: false };
    try {
        const reply = await request(
            "for-session",
            { session_id: sessionId },
            AbortSignal.timeout(5_000),
        ) as { readonly project?: { readonly role?: unknown } | null };
        const project = reply.project;
        if (project === undefined) return { definitive: false };
        if (project === null) return { definitive: true };
        if (project.role === "coordinator" || project.role === "thread") {
            return { role: project.role, definitive: true };
        }
        return { definitive: true };
    } catch {
        return { definitive: false };
    }
}

/**
 * The projects role a session keeps for its whole life. The role is written to
 * the session when it is created; sessions created before that field existed
 * are asked about on resume, and a definitive answer (including no project)
 * is stored so later starts never ask. A failed lookup stores nothing, so a
 * later resume can still find the role.
 */
export async function resolveProjectRole(
    reg: AgentRegistry,
    store: SessionStore,
    options: {
        readonly projectRole?: SessionProjectRole;
        readonly parentId?: string;
        readonly ephemeral: boolean;
        readonly sessionStartReason: "start" | "resume";
    },
): Promise<SessionProjectRole | undefined> {
    if (options.projectRole !== undefined) return options.projectRole;
    if (options.parentId !== undefined || options.ephemeral) return undefined;
    const stored = store.projectRole();
    if (stored !== undefined) return stored ?? undefined;
    if (options.sessionStartReason !== "resume") return undefined;
    const lookup = await readProjectRole(reg, store.header.id);
    if (lookup.definitive) await store.setProjectRole(lookup.role ?? null);
    return lookup.role;
}

/**
 * What a spawned subagent derives its own window from. A child follows the
 * global `context_limit` even when its parent is a coordinator.
 */
export function subagentWindowSettings(
    reg: AgentRegistry,
    settings: ModelTurnSettings,
    contextLimit = reg.options.contextLimit?.(),
): Pick<ModelTurnSettings, "availableModels" | "contextLimit"> {
    return {
        ...(settings.availableModels === undefined
            ? {}
            : { availableModels: settings.availableModels }),
        ...(contextLimit === undefined ? {} : { contextLimit }),
    };
}

export interface SessionSettingsInputs {
    readonly context?: SessionContextInputs;
    readonly models?: readonly SuggestedModel[];
    readonly reviewer?: ReviewerModelDefault;
    readonly pool?: readonly PooledModel[];
    readonly subagentDefault?: SubagentModelDefault;
    readonly refreshableProviders?: readonly string[];
    readonly providerCatalogs?: readonly ProviderCatalogState[];
}

/**
 * The settings one session resolves from the current config. A caller that
 * resolves many sessions at once passes the registry-wide inputs in, so they
 * are read once rather than once per session.
 */
export function modelSettingsForSession(
    reg: AgentRegistry,
    entry: RegisteredAgentEntry,
    inputs: SessionSettingsInputs = {},
): ModelTurnSettings {
    const cwd = entry.store.header.cwd;
    const context = sessionContextArgs(reg, entry, inputs.context);
    return settingsForClient(
        entry.modelSettings,
        entry.modelSettings.provider ?? reg.defaultProvider,
        reg.catalog,
        inputs.models ?? modelsForClient(reg),
        inputs.pool ?? reg.options.readPool?.(cwd),
        inputs.subagentDefault ?? subagentDefault(reg, cwd),
        entry.requestedReasoningEffort,
        inputs.reviewer ?? reviewerDefault(reg),
        context.contextLimit,
        context.configured,
        cwd,
        inputs.refreshableProviders ?? reg.options.refreshableProviders?.(),
        inputs.providerCatalogs ?? reg.options.providerCatalogs?.(),
        context.contextScope,
    );
}

/**
 * What a settings change saves as the default for new sessions. A
 * session-only effort keeps the model change but leaves the stored effort
 * alone, unless the new model no longer offers it.
 */
function savedDefaults(reg: AgentRegistry, settings: ModelTurnSettings): ModelTurnSettings {
    if (!isSessionOnlyEffort(settings.reasoningEffort)) {
        return settings;
    }
    const { reasoningEffort: _sessionOnly, ...model } = settings;
    return supportedModelSettings(
        {
            ...model,
            ...(reg.defaultReasoningEffort === undefined
                ? {}
                : { reasoningEffort: reg.defaultReasoningEffort }),
        },
        reg.catalog,
    );
}

export function modelsForClient(reg: AgentRegistry): readonly SuggestedModel[] {
        reg.options.refreshAvailableModels?.();
        return reg.availableModels;
    }

export function isKnownProvider(reg: AgentRegistry, provider: string): boolean {
        return isVeraProviderId(provider)
            || reg.options.customProviderIds?.().includes(provider) === true;
    }

function residentProjectRole(
    reg: AgentRegistry,
    sessionId: string | undefined,
): SessionProjectRole | undefined {
    return sessionId === undefined ? undefined : reg.agents.get(sessionId)?.projectRole;
}

async function storedProjectRole(
    reg: AgentRegistry,
    sessionId: string | undefined,
): Promise<SessionProjectRole | undefined> {
    if (sessionId === undefined) return undefined;
    const entry = reg.agents.get(sessionId);
    if (entry !== undefined) return entry.projectRole;
    // A worker-owned session is not in this registry, so its role comes from the session file.
    const sessionPath = reg.options.sessionPathForId?.(sessionId);
    if (sessionPath === undefined) return undefined;
    try {
        const header = await readSessionHeader(sessionPath);
        if (header.projectRole !== undefined) return header.projectRole ?? undefined;
        return (await readSessionProjectRole(sessionPath)) ?? undefined;
    } catch {
        return undefined;
    }
}

/** The client-facing settings for one live session, with its role's ceiling. */
function sessionClientSettings(
    reg: AgentRegistry,
    entry: RegisteredAgentEntry,
    models: readonly SuggestedModel[],
): ModelTurnSettings {
    const context = sessionContextArgs(reg, entry);
    return settingsForClient(
        entry.modelSettings,
        entry.modelSettings.provider ?? reg.defaultProvider,
        reg.catalog,
        models,
        reg.options.readPool?.(entry.store.header.cwd),
        subagentDefault(reg, entry.store.header.cwd),
        entry.requestedReasoningEffort,
        reg.reviewerDefault(),
        context.contextLimit,
        context.configured,
        entry.store.header.cwd,
        reg.options.refreshableProviders?.(),
        reg.options.providerCatalogs?.(),
        context.contextScope,
    );
}

function clientSettingsForRole(
    reg: AgentRegistry,
    workspace: string | undefined,
    role: SessionProjectRole | undefined,
): ModelTurnSettings {
        const pooled = reg.options.readPool?.(workspace);
        const context = contextArgsForRole(reg, role);
        return settingsForClient(
            {
                provider: reg.defaultProvider,
                model: reg.defaultModel,
                ...(reg.defaultReasoningEffort === undefined
                    ? {}
                    : {
                        reasoningEffort: startingReasoningEffort(
                            reg.defaultProvider,
                            reg.defaultModel,
                            reg.defaultReasoningEffort,
                            pooled,
                            reg.catalog,
                        ),
                    }),
            },
            reg.defaultProvider,
            reg.catalog,
            reg.modelsForClient(),
            pooled,
            subagentDefault(reg, workspace),
            undefined,
            reg.reviewerDefault(),
            context.contextLimit,
            // The Settings row reads an override row, so a coordinator read carries
            // the project key's own value while the session push keeps rows global.
            role === "coordinator"
                ? overridesWithContextLimit(context.configured, context.contextConfigured)
                : context.configured,
            workspace,
            reg.options.refreshableProviders?.(),
            reg.options.providerCatalogs?.(),
            context.contextScope,
        );
    }

export function readHostModelSettings(
    reg: AgentRegistry,
    workspace?: string,
    sessionId?: string,
): HostModelCatalogSettings {
    return clientSettingsForRole(reg, workspace, residentProjectRole(reg, sessionId));
}

/** The Settings read on the wire; it also resolves a worker-owned session's stored role. */
export async function readHostModelSettingsForSession(
    reg: AgentRegistry,
    workspace?: string,
    sessionId?: string,
): Promise<HostModelCatalogSettings> {
    return clientSettingsForRole(reg, workspace, await storedProjectRole(reg, sessionId));
}

export async function updateHostOverrides(
    reg: AgentRegistry,
    patch: HostOverrideSettingsPatch | null,
    workspace?: string,
    sessionId?: string,
): Promise<ModelTurnSettings | undefined> {
        const role = await storedProjectRole(reg, sessionId);
        if (role === "coordinator"
            && patch !== null
            && patch.contextLimit !== undefined) {
            const update = reg.options.updateCoordinatorContextLimit;
            if (update === undefined) return undefined;
            const { contextLimit, ...rest } = patch;
            const limit = contextLimit === null || typeof contextLimit === "number"
                ? contextLimit
                : undefined;
            if (limit === undefined) return undefined;
            await update(limit);
            if (Object.keys(rest).length > 0) {
                if (reg.options.updateOverrides === undefined) return undefined;
                await reg.options.updateOverrides(rest);
            }
            return clientSettingsForRole(reg, workspace, role);
        }
        if (reg.options.updateOverrides === undefined) {
            return undefined;
        }
        if (patch?.toolLoading !== undefined) {
            const refusal = onDemandRefusal(patch.toolLoading, offerableTools(reg.options.extensionTools ?? []));
            if (refusal !== undefined) throw new Error(refusal);
        }
        await reg.options.updateOverrides(patch === null ? clearedOverrides() : patch);
        return clientSettingsForRole(reg, workspace, role);
    }

export function reviewerDefault(reg: AgentRegistry): ReviewerModelDefault {
        return reviewerDefaultOf(reg.readReviewer());
    }

export function readReviewer(reg: AgentRegistry): ToolReviewerSettings | undefined {
        return reg.options.readReviewer === undefined
            ? reg.reviewerSettings
            : reg.options.readReviewer();
    }

export function applyReviewerPatch(reg: AgentRegistry, patch: ReviewerSettingsPatch | null): boolean | Promise<boolean> {
        if (patch === null) {
            reg.reviewerSettings = undefined;
            const write = reg.options.writeReviewer?.(null);
            return write instanceof Promise ? write.then(() => true) : true;
        }
        const carried = reg.readReviewer();
        const fallback = patch.fallback === undefined
            ? carried?.models[1]
            : patch.fallback === null
                ? undefined
                : patch.fallback;
        reg.reviewerSettings = {
            ...carried,
            models: [
                { ...patch.primary },
                ...(fallback === undefined ? [] : [{ ...fallback }]),
            ],
        };
        const write = reg.options.writeReviewer?.(reg.reviewerSettings);
        return write instanceof Promise ? write.then(() => true) : true;
    }

export function resolveModelPatch(reg: AgentRegistry, entry: RegisteredAgentEntry, patch: ModelSettingsPatch): {
        readonly settings: ModelTurnSettings;
        readonly requestedReasoningEffort?: ModelReasoningEffort;
    } | undefined {
        if (
            (patch.provider === undefined && patch.model === undefined && patch.reasoningEffort === undefined)
            || (patch.provider !== undefined && patch.provider.trim().length === 0)
            || (patch.provider !== undefined
                && !reg.isKnownProvider(patch.provider.trim()))
            || (patch.model !== undefined && patch.model.trim().length === 0)
            || (patch.reasoningEffort !== undefined
                && patch.reasoningEffort !== null
                && !isModelReasoningEffort(patch.reasoningEffort))
        ) {
            return undefined;
        }
        const provider = patch.provider?.trim()
            ?? entry.modelSettings.provider
            ?? reg.defaultProvider;
        const model = patch.model?.trim() ?? entry.modelSettings.model;
        if (
            entry.store.header.delegation !== undefined
            && !delegationAllows(entry.store.header.delegation, {
                provider,
                model,
            })
        ) {
            return undefined;
        }
        try {
            entry.adapter?.prepareProvider(provider);
        } catch {
            return undefined;
        }
        let reasoningEffort = patch.reasoningEffort === undefined
            ? entry.modelSettings.reasoningEffort
            : patch.reasoningEffort === null
                ? undefined
                : patch.reasoningEffort;
        const scope = {
            ...reg.catalog,
            repoRoot: entry.store.header.cwd,
        };
        const unnarrowed = publishedReasoningLevels(
            provider,
            model,
            reg.options.readPool?.(entry.store.header.cwd),
            reg.catalog,
        );
        const published = {
            ...unnarrowed,
            efforts: admittedEffortIds(
                provider,
                model,
                unnarrowed.efforts,
                scope,
            ),
        };
        let requestedReasoningEffort: ModelReasoningEffort | undefined;
        if (
            reasoningEffort !== undefined
            && !published.efforts.includes(reasoningEffort)
            && !effortLevelsUnknown(
                provider,
                model,
                reg.options.readPool?.(entry.store.header.cwd) ?? [],
                reg.catalog,
            )
        ) {
            if (
                published.efforts.length === 0
                && patch.model === undefined
                && patch.provider === undefined
            ) {
                return undefined;
            }
            const requested = reasoningEffort;
            reasoningEffort = inferReasoningSelection(
                requested,
                published.efforts,
                published.defaultLevel,
            ).providerEffort;
            if (reasoningEffort !== undefined && reasoningEffort !== requested) {
                requestedReasoningEffort = requested;
            }
        }
        const settings: ModelTurnSettings = {
            provider,
            model,
            ...(patch.model === undefined && modelSelectionCleared(entry.modelSettings)
                ? { selectionCleared: true } : {}),
            ...(reasoningEffort === undefined
                ? {}
                : { reasoningEffort }),
        };
        return {
            settings,
            ...(requestedReasoningEffort === undefined
                ? {}
                : { requestedReasoningEffort }),
        };
    }

export async function updateModelSettings(reg: AgentRegistry, id: string, patch: ModelSettingsPatch): Promise<ModelTurnSettings | undefined> {
        const result = await reg.applyModelSettings(id, patch);
        reg.pushWorkerState(id);
        return result;
    }

export async function applyModelSettings(reg: AgentRegistry, id: string, patch: ModelSettingsPatch): Promise<ModelTurnSettings | undefined> {
        const entry = reg.agents.get(id);
        if (entry === undefined || entry.agent.closed || entry.agent.failed) {
            return undefined;
        }
        if (patch.overrides !== undefined) {
            if (reg.options.updateOverrides === undefined) {
                return undefined;
            }
            await reg.options.updateOverrides(
                patch.overrides === null ? clearedOverrides() : patch.overrides,
            );
        }
        if (
            patch.overrides !== undefined
            && patch.contextLimit === undefined
            && patch.provider === undefined
            && patch.model === undefined
            && patch.reasoningEffort === undefined
            && patch.reviewer === undefined
        ) {
            return sessionClientSettings(reg, entry, reg.modelsForClient());
        }
        if (patch.contextLimit !== undefined) {
            // The Settings > Context row edits the ceiling this session actually
            // runs with: a coordinator's own key, everyone else's global one.
            const update = entry.projectRole === "coordinator"
                ? reg.options.updateCoordinatorContextLimit
                : reg.options.updateContextLimit;
            if (update === undefined) return undefined;
            await update(patch.contextLimit);
            if (
                patch.provider === undefined
                && patch.model === undefined
                && patch.reasoningEffort === undefined
                && patch.reviewer === undefined
            ) {
                return sessionClientSettings(reg, entry, reg.modelsForClient());
            }
        }
        if (patch.reviewer !== undefined) {
            if (!await reg.applyReviewerPatch(patch.reviewer)) {
                return undefined;
            }
            if (
                patch.provider === undefined
                && patch.model === undefined
                && patch.reasoningEffort === undefined
            ) {
                return sessionClientSettings(reg, entry, reg.modelsForClient());
            }
        }
        const resolved = reg.resolveModelPatch(entry, patch);
        if (resolved === undefined) {
            return undefined;
        }
        const settings = resolved.settings;
        await entry.store.appendModelSettings(
            settings,
            reg.originFor(entry, settings),
        );
        const saved = savedDefaults(reg, settings);
        await reg.options.updateModelDefaults?.(saved);
        reg.defaultModel = saved.model;
        reg.defaultProvider = saved.provider ?? reg.defaultProvider;
        reg.defaultReasoningEffort = saved.reasoningEffort;
        entry.modelSettings = settings;
        entry.requestedReasoningEffort = resolved.requestedReasoningEffort;
        reg.announceSessionUpdated(entry);
        return sessionClientSettings(reg, entry, reg.modelsForClient());
    }

export function effectiveDefaultPair(reg: AgentRegistry, entry: RegisteredAgentEntry): ModelTurnSettings {
        const agentPair = reg.selectedAgentDefaultPair?.(entry);
        return agentPair ?? {
            provider: reg.defaultProvider,
            model: reg.defaultModel,
            ...(reg.defaultReasoningEffort === undefined
                ? {}
                : { reasoningEffort: reg.defaultReasoningEffort }),
        };
    }

export function originFor(reg: AgentRegistry, entry: RegisteredAgentEntry, settings: ModelTurnSettings): SessionSettingOrigin {
        return samePair(settings, reg.effectiveDefaultPair(entry))
            ? "agent-default"
            : "user";
    }

export async function updateSessionModelSettings(reg: AgentRegistry, id: string, patch: ModelSettingsPatch): Promise<
        { settings: ModelTurnSettings; origin: SessionSettingOrigin } | undefined
    > {
        const result = await reg.applySessionModelSettings(id, patch);
        reg.pushWorkerState(id);
        return result;
    }

export async function applySessionModelSettings(reg: AgentRegistry, id: string, patch: ModelSettingsPatch): Promise<
        { settings: ModelTurnSettings; origin: SessionSettingOrigin } | undefined
    > {
        const entry = reg.agents.get(id);
        if (entry === undefined || entry.agent.closed || entry.agent.failed) {
            return undefined;
        }
        const resolved = reg.resolveModelPatch(entry, patch);
        if (resolved === undefined) {
            return undefined;
        }
        const origin = reg.originFor(entry, resolved.settings);
        await entry.store.appendModelSettings(resolved.settings, origin);
        entry.modelSettings = resolved.settings;
        entry.requestedReasoningEffort = resolved.requestedReasoningEffort;
        reg.announceSessionUpdated(entry);
        return {
            settings: sessionClientSettings(reg, entry, reg.modelsForClient()),
            origin,
        };
    }

export async function sessionModelSettingsHistory(reg: AgentRegistry, id: string): Promise<readonly {
        readonly settings: ModelTurnSettings;
        readonly origin: SessionSettingOrigin;
        readonly timestamp: string;
    }[]> {
        const entry = reg.agents.get(id);
        if (entry === undefined) return [];
        return (await entry.store.readModelSettingsHistory()).map((record) => ({
            settings: record.settings,
            origin: record.origin ?? "user",
            timestamp: record.timestamp,
        }));
    }

export async function poolAdd(reg: AgentRegistry, id: string, entry: { readonly provider: string; readonly model: string }, onStep: Parameters<
            NonNullable<AgentRegistryOptions["admitToPool"]>
        >[1], options?: { readonly verify?: boolean }): Promise<{
        verdict: PoolAdmissionVerdict;
        reason?: string;
        statusCode?: number;
        settings?: ModelTurnSettings;
    }> {
        const agentEntry = reg.agents.get(id);
        if (
            agentEntry === undefined
            || agentEntry.agent.closed
            || agentEntry.agent.failed
            || reg.options.admitToPool === undefined
        ) {
            return { verdict: "unavailable", reason: "admission unavailable" };
        }
        const outcome = await reg.options.admitToPool({
            provider: entry.provider.trim(),
            model: entry.model.trim(),
        }, onStep, options);
        if (outcome.verdict !== "added") {
            return outcome;
        }
        return {
            ...outcome,
            settings: sessionClientSettings(reg, agentEntry, reg.modelsForClient()),
        };
    }

export async function applyPoolAddEffect(reg: AgentRegistry, effect: { readonly models: readonly string[] }): Promise<ToolOutput> {
        if (reg.options.admitToPool === undefined) {
            return {
                kind: "output",
                output: "Pool admission is not available in this host.",
                isError: true,
            };
        }
        const lines: string[] = [];
        let failed = false;
        for (const identifier of effect.models) {
            const separator = identifier.indexOf("/");
            if (separator <= 0 || separator === identifier.length - 1) {
                lines.push(`${identifier}: not a provider/model identifier`);
                failed = true;
                continue;
            }
            const outcome = await reg.options.admitToPool({
                provider: identifier.slice(0, separator),
                model: identifier.slice(separator + 1),
            }, () => {});
            if (outcome.verdict === "added") {
                lines.push(`${identifier}: added to the pool`);
            } else if (outcome.verdict === "incompatible") {
                lines.push(`${identifier}: incompatible (${
                    outcome.reason ?? "no reason recorded"
                }); it stays out of the pool`);
            } else {
                lines.push(`${identifier}: unavailable (${
                    outcome.reason ?? "provider did not answer"
                }); nothing recorded, retry later`);
            }
        }
        return { kind: "output", output: lines.join("\n"), isError: failed };
    }

export async function refreshHostCatalog(
    reg: AgentRegistry,
    provider: string,
): Promise<readonly SuggestedModel[] | CatalogRefreshRefusal | undefined> {
        if (reg.options.refreshCatalog === undefined) {
            return undefined;
        }
        return await reg.options.refreshCatalog(provider);
    }

export async function refreshCatalog(reg: AgentRegistry, id: string, provider: string): Promise<ModelTurnSettings | CatalogRefreshRefusal | undefined> {
        const agentEntry = reg.agents.get(id);
        if (agentEntry === undefined) return catalogRefreshRefusal("No agent has that id.");
        if (agentEntry.agent.closed || agentEntry.agent.failed) {
            return catalogRefreshRefusal("That agent is no longer running.");
        }
        if (reg.options.refreshCatalog === undefined) {
            return catalogRefreshRefusal("This host cannot refresh its models.");
        }
        const refreshed = await refreshHostCatalog(reg, provider);
        if (refreshed === undefined) return catalogRefreshRefusal("This host cannot refresh its models.");
        if (isCatalogRefreshRefusal(refreshed)) return refreshed;
        return sessionClientSettings(reg, agentEntry, reg.availableModels);
    }

export async function poolRemove(reg: AgentRegistry, id: string, entry: { readonly provider: string; readonly model: string }): Promise<ModelTurnSettings | undefined> {
        const agentEntry = reg.agents.get(id);
        if (
            agentEntry === undefined
            || agentEntry.agent.closed
            || agentEntry.agent.failed
            || reg.options.removeFromPool === undefined
        ) {
            return undefined;
        }
        await reg.options.removeFromPool({
            provider: entry.provider.trim(),
            model: entry.model.trim(),
        });
        return sessionClientSettings(reg, agentEntry, reg.modelsForClient());
    }

export async function poolName(reg: AgentRegistry, id: string, entry: { readonly provider: string; readonly model: string }, name: string | null): Promise<ModelTurnSettings | undefined> {
        const agentEntry = reg.agents.get(id);
        if (
            agentEntry === undefined
            || agentEntry.agent.closed
            || agentEntry.agent.failed
            || reg.options.namePoolEntry === undefined
        ) {
            return undefined;
        }
        const named = await reg.options.namePoolEntry({
            provider: entry.provider.trim(),
            model: entry.model.trim(),
        }, name === null ? null : name.trim(), agentEntry.store.header.cwd);
        if (!named) {
            return undefined;
        }
        return sessionClientSettings(reg, agentEntry, reg.modelsForClient());
    }

export async function poolMove(reg: AgentRegistry, id: string, entry: { readonly provider: string; readonly model: string }, delta: number): Promise<ModelTurnSettings | undefined> {
        const agentEntry = reg.agents.get(id);
        if (
            agentEntry === undefined
            || agentEntry.agent.closed
            || agentEntry.agent.failed
            || reg.options.movePoolEntry === undefined
        ) {
            return undefined;
        }
        const moved = await reg.options.movePoolEntry({
            provider: entry.provider.trim(),
            model: entry.model.trim(),
        }, delta, agentEntry.store.header.cwd);
        if (!moved) {
            return undefined;
        }
        return sessionClientSettings(reg, agentEntry, reg.modelsForClient());
    }

export function subagentDefault(
    reg: AgentRegistry,
    repoRoot?: string,
    policy: SubagentPoolPolicy | undefined = reg.options.readPolicy?.(repoRoot),
): SubagentModelDefault {
    return subagentDefaultOf(
        policy ?? { allowSelf: true },
        reg.options.subagentModel,
    );
}
