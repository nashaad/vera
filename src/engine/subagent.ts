import { randomUUID } from "node:crypto";
import { subagentAssignmentPolicy } from "./subagent-assignment.ts";
import { formatSubagentResult, type SubagentExecution } from "../tools/subagent-result.ts";

import type {
    AssistantMessage,
    ModelAdapter,
    ModelReasoningEffort,
    ModelSubstitution,
} from "../model/types.ts";
import {
    defaultSessionPath,
    SessionStore,
    type SessionCreationMetadata,
} from "../store/session-store.ts";
import type { ReviewLog } from "./review-log.ts";
import type { MediateReviewDecision } from "./loop-services.ts";
import { EngineEventBus } from "./events.ts";
import { accessModeUnderAgent } from "../agents/access.ts";
import type { AgentDefinition } from "../agents/definition.ts";
import {
    resolveAgentSnapshot,
    type AgentSnapshot,
} from "../agents/snapshot.ts";
import { ToolHooks } from "./hooks.ts";
import { InboundCommandRouter } from "./inbound-command-router.ts";
import type { InstructionRoot } from "./memory.ts";
import type {
    ContextualContributionContext,
    PromptContribution,
} from "./prompt-contributions.ts";
import {
    createInProcessChannel,
    type InProcessChannel,
} from "./message-channel.ts";
import {
    BUILT_IN_PERMISSION_MODE_NAMES,
    type ApprovalMode,
    type PermissionMode,
    type PermissionRule,
} from "./permissions.ts";
import { sessionAttachmentName, sessionImages } from "../attachments/service.ts";
import { mergeUnavailableTools, unavailableTools } from "../tools/availability.ts";
import { onDemandTools } from "../tools/on-demand.ts";
import { offerableTools } from "../tools/execute.ts";
import type { ToolLoadingEntries } from "../tools/tool-loading.ts";
import {
    createProtocolEncoder,
    isToolApprovalUiRequestUpdate,
    type ToolApprovalUiRequestUpdate,
} from "./protocol.ts";
import { PromptPrefixTracker } from "./prompt-prefix-drift.ts";
import { PromptHistoryTracker } from "./prompt-history-drift.ts";
import type { ModelFallbackPolicy } from "./recovery.ts";
import type { ModelTurnSettings } from "./model-settings.ts";
import {
    createRoutedToolReviewer,
    type ToolReviewerSettings,
} from "./reviewer.ts";
import { reviewerFallbackModel } from "./reviewer-fallback.ts";
import {
    createReviewerProfileRouter,
    injectSessionStartContext,
    restoreContextAfterCompaction,
    runTurn,
    sessionScratchDir,
    type RunTurnState,
    type SessionCompactionOptions,
} from "./run-turn.ts";
import { createCompactionController } from "./compaction-controller.ts";
import type { ToolResultLimits } from "./tool-result-history.ts";
import { newStashingToolRuntime } from "./preimage.ts";
import { isChatFolder } from "../store/chat-folder.ts";
import type {
    ApplyToolEffect,
    RegisteredTool,
    SpawnSubagentEffect,
    ToolEffectContext,
} from "../tools/types.ts";
import type { ManagedProcessRegistry } from "../tools/process-runtime.ts";
import type { CheckSkillFile, ToolRuntime } from "../tools/runtime.ts";
import type { PooledModel } from "../model/catalog-view.ts";
import {
    modelRef,
    resolveAssignedSubagentModel,
    type LadderCandidate,
    type LadderPool,
    type RelativeEffort,
} from "../model/subagent-ladder.ts";
import {
    DEFAULT_MAX_CONCURRENT_CHILD_AGENTS,
    validChildAgentLimit,
} from "./agent-limits.ts";

export interface CreateSubagentEffectApplierOptions {
    readonly adapter: ModelAdapter;
    readonly workspace: string;
    readonly readToolOptions?: () => Readonly<Record<string, unknown>>;
    readonly parentSessionId?: string;
    /** The parent's hooks. The child runs on them, and they hear `subagent_finished`. */
    readonly hooks?: ToolHooks;
    readonly instructionRoot?: InstructionRoot;
    readonly scratchDir?: string;
    readonly processRegistry?: ManagedProcessRegistry;
    readonly disabledPromptContributions?: readonly string[];
    readonly toolLoading?: ToolLoadingEntries;
    readonly modelFallback?: ModelFallbackPolicy;
    readonly sessionPathForId?: (sessionId: string) => string;
    readonly relayToolApproval?: ChildToolApprovalRelay;
    readonly maxConcurrentChildren?: number;
    readonly extensionTools?: readonly RegisteredTool[];
    readonly loadContextualContributions?: (
        instructionRoot: InstructionRoot,
        allowedSkills?: readonly string[],
        context?: ContextualContributionContext,
    ) => Promise<readonly PromptContribution[]>;
    readonly checkSkillFile?: CheckSkillFile;
    readonly offerTools?: boolean;
    readonly loadOptionalContext?: boolean;
    readonly sessionMetadata?: SessionCreationMetadata;
    /** The parent's folders at the moment of the spawn. */
    readonly readParentFolders?: () => Pick<SessionCreationMetadata, "writeRoots" | "addedFolders">;
    readonly readPool?: () => readonly PooledModel[];
    /** The window the child derives its own budgets from; the parent's catalog and limit, not its model. */
    readonly readWindowSettings?: () =>
        Pick<ModelTurnSettings, "availableModels" | "contextLimit">;
    readonly bindCompaction?: (
        route: SubagentModelRoute & { readonly sessionId: string },
    ) => SessionCompactionOptions | undefined;
    readonly readToolResults?: () => ToolResultLimits | undefined;
    readonly subagentModel?: SpawnModelDefault;
    readonly readPolicy?: () => SubagentPoolPolicy;
    readonly requestMissingConfiguration?: RequestMissingSubagentConfiguration;
    readonly reviewer?: ToolReviewerSettings;
    readonly reviewerFallbackEffort?: ModelReasoningEffort;
    readonly reviewerFallbackLevels?: readonly ModelReasoningEffort[];
    readonly reviewers?: Readonly<Record<string, ToolReviewerSettings>>;
    readonly reviewLog?: ReviewLog;
    readonly readReviewer?: () => ToolReviewerSettings | undefined;
    readonly mediateReviewDecision?: MediateReviewDecision;
    readonly permissionModes?: Readonly<Record<string, PermissionMode>>;
    readonly permissionRules?: readonly PermissionRule[];
    /** Reads the current whole-tool deny rules; config can change while a session is open. */
    readonly readPermissionRules?: () => readonly PermissionRule[];
    readonly unavailableTools?: ReadonlySet<string>;
    readonly loadAgent?: (
        name: string,
    ) => Promise<AgentDefinition | undefined>;
}

export interface SubagentModelRoute {
    readonly provider?: string;
    readonly model: string;
}

export interface SpawnModelDefault {
    readonly provider?: string;
    readonly model: string;
    readonly reasoningEffort?: ModelReasoningEffort;
}

export interface MissingSubagentConfigurationRequest {
    readonly description: string;
    readonly model?: string;
    readonly reasoningEffort?: ModelReasoningEffort;
    readonly agentDefault?: SpawnModelDefault;
}

export type RequestMissingSubagentConfiguration = (
    request: MissingSubagentConfigurationRequest,
    context: ToolEffectContext,
    signal: AbortSignal,
) => Promise<SpawnModelResolution>;

export type SpawnModelResolution =
    | {
        readonly ok: true;
        readonly provider?: string;
        readonly model: string;
        readonly reasoningEffort?: ModelReasoningEffort;
        readonly notice?: string;
        readonly substitutions?: readonly ModelSubstitution[];
    }
    | {
        readonly ok: false;
        readonly reason:
            | "configuration_required"
            | "not_permitted"
            | "unavailable"
            | "cancelled";
        readonly error: string;
    };

export interface SubagentPoolPolicy {
    readonly candidates?: readonly PooledModel[];
    readonly assigned?: readonly SpawnModelDefault[];
    readonly assignments?: Readonly<Record<string, readonly SpawnModelDefault[]>>;
    readonly allowSelf?: boolean;
    readonly allow?: readonly string[];
    readonly deny?: readonly string[];
    readonly failsafe?: readonly string[];
    readonly families?: Readonly<Record<string, string>>;
    readonly tools?: Readonly<Record<string, boolean>>;
    readonly selfEffort?: RelativeEffort;
    readonly subagentDefault?: string;
}

export function subagentModelBoundary(
    policy: SubagentPoolPolicy | undefined,
    context: Pick<
        ToolEffectContext,
        "provider" | "model" | "reasoningEffort"
    >,
): readonly ModelTurnSettings[] {
    const provider = context.provider ?? "";
    const models: ModelTurnSettings[] = (policy?.assigned ?? []).map((entry) => ({
        ...((entry.provider ?? provider) === ""
            ? {}
            : { provider: entry.provider ?? provider }),
        model: entry.model,
        ...(entry.reasoningEffort === undefined
            ? {}
            : { reasoningEffort: entry.reasoningEffort }),
    }));
    if (policy?.allowSelf === true) {
        models.push({
            ...(provider === "" ? {} : { provider }),
            model: context.model,
            ...(context.reasoningEffort === undefined
                ? {}
                : { reasoningEffort: context.reasoningEffort }),
        });
    }
    const seen = new Set<string>();
    return models.filter((entry) => {
        const ref = modelRef(entry.provider ?? "", entry.model);
        if (seen.has(ref)) return false;
        seen.add(ref);
        return true;
    });
}

export function resolveSpawnModelChoice(
    effect: { readonly model?: string; readonly reasoningEffort?: string },
    context: ToolEffectContext,
    readPool?: () => readonly PooledModel[],
    subagentModel?: SpawnModelDefault,
    policy?: SubagentPoolPolicy,
    agentDefault?: SpawnModelDefault,
): SpawnModelResolution {
    const sessionProvider = context.provider ?? "";
    const pool = readPool?.() ?? [];
    const suggested = effect.model === undefined
        ? undefined
        : poolNamed(effect.model, pool) ?? effect.model;
    const configuredDefault = agentDefault === undefined
        ? policy?.subagentDefault
            ?? (subagentModel === undefined
            ? undefined
            : modelRef(
                subagentModel.provider ?? sessionProvider,
                subagentModel.model,
            ))
        : modelRef(
            agentDefault.provider ?? sessionProvider,
            agentDefault.model,
        );
    const assigned = policy?.assigned ?? [];
    if (assigned.length === 0 && policy?.allowSelf !== true) {
        return {
            ok: false,
            reason: "configuration_required",
            error: "No subagent models are configured. Choose models in Defaults -> Subagents.",
        };
    }
    const outcome = resolveAssignedSubagentModel(
        {
            ...(suggested === undefined ? {} : { requested: suggested }),
            ...(effect.reasoningEffort === undefined
                ? {}
                : { requestedEffort: effect.reasoningEffort }),
            ...(configuredDefault === undefined ? {} : {
                preferred: configuredDefault,
            }),
            ...(agentDefault?.reasoningEffort === undefined
                    && (agentDefault !== undefined
                        || subagentModel?.reasoningEffort === undefined)
                ? {}
                : {
                    preferredEffort: agentDefault?.reasoningEffort
                        ?? subagentModel?.reasoningEffort,
                }),
            assigned: assigned.map((entry) => ({
                provider: entry.provider ?? sessionProvider,
                model: entry.model,
                ...(entry.reasoningEffort === undefined
                    ? {}
                    : { effort: entry.reasoningEffort }),
            })),
            allowSelf: policy?.allowSelf === true,
            sessionProvider,
            sessionModel: context.model,
            ...(context.reasoningEffort === undefined
                ? {}
                : { sessionEffort: context.reasoningEffort }),
            ...(policy?.selfEffort === undefined
                ? {}
                : { selfEffort: policy.selfEffort }),
        },
        ladderPool(context, policy?.candidates ?? pool, policy),
    );
    if (!outcome.ok) {
        return {
            ok: false,
            reason: outcome.reason,
            error: outcome.error,
        };
    }
    return {
        ok: true,
        ...(outcome.provider === "" ? {} : { provider: outcome.provider }),
        model: outcome.model,
        ...(outcome.effort === undefined
            ? {}
            : { reasoningEffort: outcome.effort }),
        ...(outcome.notice === undefined ? {} : { notice: outcome.notice }),
        ...(outcome.substitutions.length === 0
            ? {}
            : { substitutions: outcome.substitutions }),
    };
}

function ladderPool(
    context: ToolEffectContext,
    pool: readonly PooledModel[],
    policy: SubagentPoolPolicy | undefined,
): LadderPool {
    const families = policy?.families ?? {};
    const tools = policy?.tools ?? {};
    const models: LadderCandidate[] = pool.map((entry) => {
            const ref = modelRef(entry.provider, entry.model);
            return {
                provider: entry.provider,
                model: entry.model,
                ...(families[ref] === undefined
                    ? {}
                    : { family: families[ref] }),
                ...(tools[ref] === undefined ? {} : { tools: tools[ref] }),
                available: entry.available,
                levels: entry.levels.map((level) => level.id),
                ...(entry.defaultLevel === undefined
                    ? {}
                    : { defaultLevel: entry.defaultLevel }),
            };
        });
    const sessionProvider = context.provider ?? "";
    const declared: readonly {
        provider: string;
        model: string;
        effort?: string;
    }[] = [
        {
            provider: sessionProvider,
            model: context.model,
            ...(context.reasoningEffort === undefined
                ? {}
                : { effort: context.reasoningEffort }),
        },
    ];
    for (const entry of declared) {
        const ref = modelRef(entry.provider, entry.model);
        if (models.some((known) => modelRef(known.provider, known.model) === ref)) {
            continue;
        }
        models.push({
            provider: entry.provider,
            model: entry.model,
            ...(families[ref] === undefined ? {} : { family: families[ref] }),
            ...(tools[ref] === undefined ? {} : { tools: tools[ref] }),
            available: true,
            ...(entry.effort === undefined
                ? {}
                : { defaultLevel: entry.effort }),
        });
    }
    return {
        models,
        ...(policy?.allow === undefined ? {} : { allow: policy.allow }),
        ...(policy?.deny === undefined ? {} : { deny: policy.deny }),
        ...(policy?.failsafe === undefined
            ? {}
            : { failsafe: policy.failsafe }),
    };
}

function poolNamed(
    ref: string,
    pool: readonly PooledModel[],
): string | undefined {
    if (ref.includes("/")) {
        return undefined;
    }
    const entry = pool.find((candidate) => candidate.poolName === ref);
    return entry === undefined
        ? undefined
        : `${entry.provider}/${entry.model}`;
}

export interface RunSubagentOptions {
    readonly readToolOptions?: () => Readonly<Record<string, unknown>>;
    readonly adapter: ModelAdapter;
    readonly provider?: string;
    readonly model: string;
    readonly description: string;
    /** What the user asked the parent for. The description is the parent's own wording. */
    readonly userWords?: string;
    readonly workspace: string;
    readonly parentSessionId?: string;
    readonly hooks?: ToolHooks;
    readonly instructionRoot?: InstructionRoot;
    readonly scratchDir?: string;
    readonly processRegistry?: ManagedProcessRegistry;
    readonly disabledPromptContributions?: readonly string[];
    readonly toolLoading?: ToolLoadingEntries;
    readonly approvalMode: ApprovalMode;
    readonly reasoningEffort?: ModelReasoningEffort;
    readonly modelFallback?: ModelFallbackPolicy;
    readonly sessionId?: string;
    readonly sessionPath?: string;
    readonly signal?: AbortSignal;
    readonly relayToolApproval?: ChildToolApprovalRelay;
    readonly extensionTools?: readonly RegisteredTool[];
    readonly loadContextualContributions?: (
        instructionRoot: InstructionRoot,
        allowedSkills?: readonly string[],
        context?: ContextualContributionContext,
    ) => Promise<readonly PromptContribution[]>;
    readonly checkSkillFile?: CheckSkillFile;
    readonly offerTools?: boolean;
    readonly loadOptionalContext?: boolean;
    readonly sessionMetadata?: SessionCreationMetadata;
    readonly reviewer?: ToolReviewerSettings;
    readonly reviewerFallbackEffort?: ModelReasoningEffort;
    readonly reviewers?: Readonly<Record<string, ToolReviewerSettings>>;
    readonly reviewLog?: ReviewLog;
    readonly readReviewer?: () => ToolReviewerSettings | undefined;
    readonly mediateReviewDecision?: MediateReviewDecision;
    readonly permissionModes?: Readonly<Record<string, PermissionMode>>;
    readonly permissionRules?: readonly PermissionRule[];
    /** Reads the current whole-tool deny rules; config can change while a session is open. */
    readonly readPermissionRules?: () => readonly PermissionRule[];
    readonly unavailableTools?: ReadonlySet<string>;
    readonly selectedAgent?: AgentSnapshot;
    readonly clampPermissionMode?: ApprovalMode;
    readonly availableModels?: ModelTurnSettings["availableModels"];
    readonly availableReasoningEfforts?: ModelTurnSettings["availableReasoningEfforts"];
    readonly contextLimit?: number;
    readonly compaction?: SessionCompactionOptions;
    readonly toolResults?: ToolResultLimits;
}

export type ChildToolApprovalRelay = (
    update: ToolApprovalUiRequestUpdate,
    sourceAgentId: string,
    sourceTask: string,
    signal: AbortSignal,
) => Promise<"allow_once" | "deny">;

export interface SubagentResult {
    readonly text: string;
    readonly execution?: SubagentExecution;
    readonly isError: boolean;
    readonly sessionId: string;
    readonly sessionPath: string;
}

export type SubagentSpawnOutcome =
    | {
        readonly ok: true;
        readonly result: SubagentResult;
        readonly notice?: string;
        readonly substitutions: readonly ModelSubstitution[];
    }
    | { readonly ok: false; readonly error: string };

export type SpawnSubagent = (
    effect: SpawnSubagentEffect,
    signal: AbortSignal,
    context: ToolEffectContext,
) => Promise<SubagentSpawnOutcome>;

export function createSubagentEffectApplier(
    options: CreateSubagentEffectApplierOptions,
): ApplyToolEffect {
    return subagentEffectApplier(createSubagentSpawner(options));
}

export function subagentEffectApplier(spawn: SpawnSubagent): ApplyToolEffect {
    return async (effect, signal, context) => {
        if (effect.type !== "spawn_subagent") {
            throw new Error(`Unsupported subagent effect: ${effect.type}`);
        }
        const outcome = await spawn(effect, signal, context);
        if (!outcome.ok) {
            return { kind: "output", output: outcome.error, isError: true };
        }
        const output = formatSubagentResult(
            outcome.result.text,
            outcome.result.execution,
        );
        return {
            kind: "output",
            output: outcome.notice === undefined
                ? output
                : `${outcome.notice}\n\n${output}`,
            isError: outcome.result.isError,
            ...(outcome.substitutions.length === 0
                ? {}
                : { substitutions: outcome.substitutions }),
        };
    };
}

/** One spawner per parent session: every caller shares its child limit. */
export function createSubagentSpawner(
    options: CreateSubagentEffectApplierOptions,
): SpawnSubagent {
    const maxConcurrentChildren = validChildAgentLimit(
        options.maxConcurrentChildren ?? DEFAULT_MAX_CONCURRENT_CHILD_AGENTS,
    );
    let activeChildren = 0;
    return async (effect, signal, context) => {
        if (activeChildren >= maxConcurrentChildren) {
            return {
                ok: false,
                error:
                    `Subagent limit reached (${maxConcurrentChildren} running).`,
            };
        }
        let selected: AgentSnapshot | undefined;
        let agentDefault: SpawnModelDefault | undefined;
        let childApprovalMode = context.approvalMode;
        if (effect.agent !== undefined) {
            if (options.loadAgent === undefined) {
                return {
                    ok: false,
                    error: "This host does not support agents.",
                };
            }
            const definition = await options.loadAgent(effect.agent);
            if (definition === undefined) {
                return {
                    ok: false,
                    error: `No agent named ${effect.agent}`,
                };
            }
            if (definition.nudges !== undefined) {
                return {
                    ok: false,
                    error:
                        `Agent ${definition.name} carries nudges, which a subagent cannot show.`,
                };
            }
            selected = narrowAgainstParent(
                resolveAgentSnapshot(definition),
                context.selectedAgent,
            );
            const narrowedMode = accessModeUnderAgent(
                selected,
                context.approvalMode,
                [
                    ...BUILT_IN_PERMISSION_MODE_NAMES,
                    ...Object.keys(options.permissionModes ?? {}),
                ],
            );
            if (narrowedMode === undefined) {
                return {
                    ok: false,
                    error:
                        `Agent ${definition.name} forbids permission mode ${context.approvalMode} and has no narrower mode to run in.`,
                };
            }
            childApprovalMode = narrowedMode;
            if (
                effect.model === undefined
                && definition.defaultPair !== undefined
            ) {
                const named = poolNamed(
                    definition.defaultPair.name,
                    options.readPool?.() ?? [],
                );
                if (named !== undefined) {
                    const separator = named.indexOf("/");
                    agentDefault = {
                        provider: named.slice(0, separator),
                        model: named.slice(separator + 1),
                        ...(definition.defaultPair.effort === undefined
                            ? {}
                            : {
                                reasoningEffort: definition.defaultPair
                                    .effort as ModelReasoningEffort,
                            }),
                    };
                }
            }
        }
        const assignment = selected?.subagentAssignment;
        let policy = subagentAssignmentPolicy(options.readPolicy?.(), assignment);
        let resolved = resolveSpawnModelChoice(
            effect,
            context,
            options.readPool,
            options.subagentModel,
            policy,
            agentDefault,
        );
        if (
            !resolved.ok
            && resolved.reason === "configuration_required"
            && assignment === undefined
            && options.requestMissingConfiguration !== undefined
        ) {
            resolved = await options.requestMissingConfiguration({
                description: effect.description,
                ...(effect.model === undefined ? {} : { model: effect.model }),
                ...(effect.reasoningEffort === undefined ? {} : {
                    reasoningEffort: effect.reasoningEffort,
                }),
                ...(agentDefault === undefined ? {} : { agentDefault }),
            }, context, signal);
            policy = options.readPolicy?.();
        }
        if (!resolved.ok) {
            return {
                ok: false,
                error: assignment === undefined
                    ? resolved.error
                    : `Cannot start ${selected!.name} on Defaults -> ${assignment}: ${
                        resolved.reason === "configuration_required"
                            ? "no selectable models are assigned. Configure this assignment in /defaults."
                            : resolved.error
                    }`,
            };
        }
        if (activeChildren >= maxConcurrentChildren) {
            return {
                ok: false,
                error:
                    `Subagent limit reached (${maxConcurrentChildren} running).`,
            };
        }
        const notice = resolved.notice;
        const substitutions = resolved.substitutions ?? [];
        activeChildren += 1;
        const sessionId = randomUUID();
        const {
            disabledPromptContributions,
            toolLoading,
            reviewer,
            reviewers,
            permissionModes,
            permissionRules,
        } = options;
        const parentSessionId = context.sessionId ?? options.parentSessionId;
        const inheritedUnavailable = mergeUnavailableTools(
            options.unavailableTools,
            context.unavailableTools === undefined
                ? undefined
                : new Set(context.unavailableTools),
        );
        const parentWindow = options.readWindowSettings?.() ?? {};
        const reviewerFallbackEffort = options.reviewerFallbackEffort;
        const provider = resolved.provider ?? context.provider;
        const parentLevels = resolved.model === context.model && provider === context.provider
            ? options.reviewerFallbackLevels
            : undefined;
        const levels = reviewerFallbackEffort === undefined ? undefined : parentLevels ?? (
            options.readPool?.().find((entry) => entry.available
                && entry.provider === provider && entry.model === resolved.model)
            ?? policy?.candidates?.find((entry) => entry.available
                && entry.provider === provider && entry.model === resolved.model)
            ?? parentWindow.availableModels?.find((entry) =>
                entry.provider === provider && entry.model === resolved.model)
        )?.levels.map((level) => level.id);
        const compaction = options.bindCompaction?.({
            ...(resolved.provider === undefined
                ? {}
                : { provider: resolved.provider }),
            model: resolved.model,
            sessionId,
        });
        const toolResults = options.readToolResults?.();
        try {
            const result = await runSubagent({
                adapter: options.adapter,
                ...(resolved.provider === undefined
                    ? {}
                    : { provider: resolved.provider }),
                model: resolved.model,
                description: effect.description,
                ...(context.userWords === undefined ? {} : { userWords: context.userWords }),
                workspace: options.workspace,
                readToolOptions: options.readToolOptions,
                ...(options.hooks === undefined ? {} : { hooks: options.hooks }),
                ...(options.instructionRoot === undefined
                    ? {}
                    : { instructionRoot: options.instructionRoot }),
                ...(options.scratchDir === undefined
                    ? {}
                    : { scratchDir: options.scratchDir }),
                ...(options.processRegistry === undefined
                    ? {}
                    : { processRegistry: options.processRegistry }),
                ...(disabledPromptContributions === undefined ? {} : {
                    disabledPromptContributions,
                }),
                ...(toolLoading === undefined ? {} : { toolLoading }),
                ...(inheritedUnavailable === undefined ? {} : { unavailableTools: inheritedUnavailable }),
                ...(options.readPermissionRules === undefined
                    ? {}
                    : { readPermissionRules: options.readPermissionRules }),
                approvalMode: childApprovalMode,
                extensionTools: options.extensionTools,
                ...(options.loadContextualContributions === undefined ? {} : {
                    loadContextualContributions:
                        options.loadContextualContributions,
                }),
                ...(options.checkSkillFile === undefined
                    ? {}
                    : { checkSkillFile: options.checkSkillFile }),
                offerTools: options.offerTools,
                loadOptionalContext: options.loadOptionalContext,
                sessionMetadata: parentSessionId === undefined
                    ? options.sessionMetadata
                    : {
                        ...options.sessionMetadata,
                        ...options.readParentFolders?.(),
                        parentId: parentSessionId,
                        delegation: {
                            kind: "subagent",
                            parentId: parentSessionId,
                            models: subagentModelBoundary(policy, context),
                        },
                    },
                parentSessionId,
                signal,
                sessionId,
                ...(parentWindow.availableModels === undefined
                    ? {}
                    : { availableModels: parentWindow.availableModels }),
                ...(parentWindow.contextLimit === undefined
                    ? {}
                    : { contextLimit: parentWindow.contextLimit }),
                ...(compaction === undefined ? {} : { compaction }),
                ...(toolResults === undefined ? {} : { toolResults }),
                ...(options.relayToolApproval === undefined
                    ? {}
                    : { relayToolApproval: options.relayToolApproval }),
                ...(resolved.reasoningEffort === undefined
                    ? {}
                    : { reasoningEffort: resolved.reasoningEffort }),
                ...(options.sessionPathForId === undefined
                    ? {}
                    : { sessionPath: options.sessionPathForId(sessionId) }),
                ...(reviewer === undefined ? {} : { reviewer }),
                ...(reviewerFallbackEffort === undefined ? {} : { reviewerFallbackEffort }),
                ...(levels === undefined ? {} : { availableReasoningEfforts: levels }),
                ...(reviewers === undefined ? {} : { reviewers }),
                ...(options.reviewLog === undefined
                    ? {}
                    : { reviewLog: options.reviewLog }),
                ...(options.readReviewer === undefined
                    ? {}
                    : { readReviewer: options.readReviewer }),
                ...(options.mediateReviewDecision === undefined
                    ? {}
                    : { mediateReviewDecision: options.mediateReviewDecision }),
                ...(permissionModes === undefined ? {} : { permissionModes }),
                ...(permissionRules === undefined ? {} : { permissionRules }),
                ...(selected === undefined ? {} : { selectedAgent: selected }),
                clampPermissionMode: context.approvalMode,
            });
            if (parentSessionId !== undefined) {
                options.hooks?.notifySubagentFinished({
                    type: "subagent_finished",
                    parentSessionId,
                    subagentId: result.sessionId,
                    workspace: options.workspace,
                    background: false,
                    outcome: result.isError ? "error" : "completed",
                    text: result.text,
                });
            }
            return {
                ok: true,
                result,
                ...(notice === undefined ? {} : { notice }),
                substitutions,
            };
        } finally {
            activeChildren -= 1;
        }
    };
}

export async function runSubagent(
    options: RunSubagentOptions,
): Promise<SubagentResult> {
    const channel = createInProcessChannel();
    const childSignal = options.signal ?? new AbortController().signal;
    const onAbort = (): void => channel.client.send({ type: "abort" });
    const readPermissionRules = (): readonly PermissionRule[] =>
        options.readPermissionRules?.() ?? options.permissionRules ?? [];
    let toolRuntime: ToolRuntime | undefined;
    options.signal?.addEventListener("abort", onAbort, { once: true });

    try {
        options.signal?.throwIfAborted();
        const sessionId = options.sessionId ?? randomUUID();
        const store = await SessionStore.create(
            options.sessionPath ?? defaultSessionPath(sessionId),
            {
                sessionId,
                cwd: options.workspace,
                ...(options.parentSessionId === undefined
                    ? {}
                    : { parentId: options.parentSessionId }),
                ...options.sessionMetadata,
            },
        );
        options.signal?.throwIfAborted();
        await store.appendApprovalMode(options.approvalMode);
        options.signal?.throwIfAborted();
        await store.appendModelSettings({
            ...(options.provider === undefined ? {} : { provider: options.provider }),
            model: options.model,
            ...(options.reasoningEffort === undefined
                ? {}
                : { reasoningEffort: options.reasoningEffort }),
        });
        if (options.selectedAgent !== undefined) {
            await store.appendSelectedAgent(
                options.selectedAgent.name,
                options.selectedAgent,
            );
        }
        options.signal?.throwIfAborted();
        const events = new EngineEventBus();
        const protocol = createProtocolEncoder(
            channel.engine,
            sessionAttachmentName(store),
            undefined,
            undefined,
            () => store.usageSummary(),
            () => store.deliveredMessages(),
        );
        events.subscribe(protocol);
        const instructionRoot: InstructionRoot = options.instructionRoot
            ?? { path: options.workspace, source: "workspace" };
        const reviewToolCall = createRoutedToolReviewer(
            options.adapter,
            {
                ...(options.readReviewer?.() ?? options.reviewer ?? {
                    models: [reviewerFallbackModel({
                        model: options.model,
                        ...(options.provider === undefined
                            ? {}
                            : { provider: options.provider }),
                        ...(options.reasoningEffort === undefined
                            ? {}
                            : { reasoningEffort: options.reasoningEffort }),
                        ...(options.availableReasoningEfforts === undefined
                            ? {}
                            : { availableReasoningEfforts: options.availableReasoningEfforts }),
                    }, options.reviewerFallbackEffort)],
                }),
                ...(options.reviewLog === undefined
                    ? {}
                    : { log: options.reviewLog }),
            },
        );
        toolRuntime = newStashingToolRuntime(
            options.workspace,
            sessionId,
            undefined,
            instructionRoot.path,
            options.processRegistry,
            true,
            options.scratchDir,
            () => options.approvalMode,
            store.header.readRoots,
        );
        toolRuntime.readToolOptions = options.readToolOptions;
        toolRuntime.readAddedFolders = () => store.addedFolders();
        toolRuntime.checkSkillFile = options.checkSkillFile;
        const inbound = new InboundCommandRouter(channel.engine, events);
        const readModelSettings = (): ModelTurnSettings => ({
            ...(options.provider === undefined ? {} : { provider: options.provider }),
            model: options.model,
            ...(options.reasoningEffort === undefined
                ? {}
                : { reasoningEffort: options.reasoningEffort }),
            ...(options.availableModels === undefined
                ? {}
                : { availableModels: options.availableModels }),
            ...(options.contextLimit === undefined
                ? {}
                : { contextLimit: options.contextLimit }),
        });
        const compaction = createCompactionController({
            store,
            model: options.model,
            scratchDir: options.scratchDir ?? sessionScratchDir(sessionId),
            events,
            readCompaction: () => options.compaction,
            readToolResults: () => options.toolResults,
            readModelSettings,
            inbound,
            afterCompacted: async (contextWindow) => {
                const contextAdded = await restoreContextAfterCompaction(state, contextWindow);
                if (contextAdded) {
                    protocol.checkpoint(state.messages, store.activeMessageStamps());
                }
                return contextAdded;
            },
        });
        const state: RunTurnState = {
            turnRole: "worker",
            sessionId,
            messages: [],
            store,
            ...sessionImages(store),
            modelContext: compaction.modelContext,
            historyLineage: compaction.historyLineage,
            contextWatch: compaction.contextWatch,
            ...(options.compaction === undefined
                ? {}
                : { compactionPolicy: options.compaction }),
            compact: (signal, pendingMessages, context, turn, force = false) =>
                compaction.compact(signal, force, pendingMessages, context, turn),
            enforceWindow: (signal, context, turn) =>
                compaction.enforceWindow(signal, context, turn),
            ...(options.toolResults === undefined
                ? {}
                : { toolResults: options.toolResults }),
            toolRuntime,
            instructionRoot,
            inbound,
            events,
            hooks: options.hooks ?? new ToolHooks(),
            approvalMode: options.approvalMode,
            ...(store.header.writeRoots === undefined
                ? {}
                : { writeRoots: store.header.writeRoots }),
            ...(store.header.readRoots === undefined
                ? {}
                : { readRoots: store.header.readRoots }),
            ...(options.selectedAgent === undefined ? {} : {
                readSelectedAgent: () => options.selectedAgent,
            }),
            ...(options.clampPermissionMode === undefined
                ? {}
                : { clampPermissionMode: options.clampPermissionMode }),
            firedNudges: new Set<string>(),
            injectedRulePaths: new Set<string>(),
            extensionTools: options.extensionTools,
            ...(options.loadContextualContributions === undefined ? {} : {
                loadContextualContributions:
                    options.loadContextualContributions,
            }),
            offerTools: options.offerTools ?? true,
            loadOptionalContext: options.loadOptionalContext ?? true,
            reviewToolCall,
            ...(options.mediateReviewDecision === undefined
                ? {}
                : { mediateReviewDecision: options.mediateReviewDecision }),
            reviewToolCallForProfile: createReviewerProfileRouter(
                reviewToolCall,
                options.adapter,
                () => options.reviewers,
                options.reviewLog,
            ),
            ...(options.permissionModes === undefined
                ? {}
                : { permissionModes: options.permissionModes }),
            get permissionRules() {
                return readPermissionRules();
            },
            promptPrefixTracker: new PromptPrefixTracker(),
            promptHistoryTracker: new PromptHistoryTracker(),
            ...(options.scratchDir === undefined
                ? {}
                : { scratchDir: options.scratchDir }),
            ...(isChatFolder(store.path, options.workspace)
                ? { chatFolder: true as const }
                : {}),
            ...(options.disabledPromptContributions === undefined ? {} : {
                disabledPromptContributions:
                    options.disabledPromptContributions,
            }),
            onDemandTools: onDemandTools(offerableTools(options.extensionTools ?? []), options.toolLoading),
            unavailableTools: mergeUnavailableTools(
                options.unavailableTools,
                unavailableTools(
                    offerableTools(options.extensionTools ?? []),
                    options.toolLoading,
                    readPermissionRules(),
                ),
            ) ?? new Set<string>(),
            ...(options.modelFallback === undefined
                ? {}
                : { modelFallback: options.modelFallback }),
        };
        await injectSessionStartContext(state, "start");
        protocol.checkpoint(state.messages, store.activeMessageStamps());
        channel.client.send({
            type: "prompt",
            content: options.description,
            approvalUserText: options.userWords ?? "",
        });
        const updates = drainChildUpdates(
            channel.client,
            sessionId,
            options.description,
            childSignal,
            options.relayToolApproval,
        );
        let execution: SubagentExecution | undefined;
        const adapter: ModelAdapter = {
            get supportsImageInput() { return options.adapter.supportsImageInput; },
            ...(options.adapter.imageInputSupport === undefined ? {} : {
                imageInputSupport: options.adapter.imageInputSupport.bind(options.adapter),
            }),
            ...(options.adapter.supportsImageInputFor === undefined ? {} : {
                supportsImageInputFor: options.adapter.supportsImageInputFor.bind(options.adapter),
            }),
            stream(request) {
                execution = {
                    ...(options.selectedAgent === undefined ? {} : {
                        agent: options.selectedAgent.name,
                    }),
                    ...(request.provider === undefined ? {} : { provider: request.provider }),
                    model: request.model,
                    ...(request.reasoningEffort === undefined ? {} : {
                        reasoningEffort: request.reasoningEffort,
                    }),
                };
                return options.adapter.stream(request);
            },
        };
        const finalMessage = await runTurn(
            adapter,
            options.model,
            { ...state, readModelSettings },
            options.reasoningEffort,
        );
        await updates;
        options.signal?.throwIfAborted();
        return {
            text: finalText(finalMessage),
            ...(execution === undefined ? {} : { execution }),
            isError: finalMessage.stopReason !== "stop",
            sessionId,
            sessionPath: store.path,
        };
    } finally {
        await toolRuntime?.close();
        options.signal?.removeEventListener("abort", onAbort);
    }
}

async function drainChildUpdates(
    client: InProcessChannel["client"],
    sourceAgentId: string,
    sourceTask: string,
    signal: AbortSignal,
    relayToolApproval?: ChildToolApprovalRelay,
): Promise<void> {
    while (true) {
        const update = await client.receive();
        if (update.type === "ui_request") {
            const decision = isToolApprovalUiRequestUpdate(update)
                && relayToolApproval !== undefined
                ? await relayToolApproval(
                    update,
                    sourceAgentId,
                    sourceTask,
                    signal,
                )
                : "deny";
            client.send({
                type: "ui_response",
                requestId: update.requestId,
                response: update.request.type === "tool_approval"
                    ? { type: "tool_approval", decision }
                    : { type: "user_question", outcome: "cancelled" },
            });
        }
        if (update.type === "turn_finished") {
            return;
        }
    }
}

function finalText(message: AssistantMessage): string {
    const text = message.content
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join("\n")
        .trim();
    if (message.stopReason === "stop") {
        return text || "Subagent finished without a text summary.";
    }
    const error = message.errorMessage?.trim() ?? "";
    return [text, error].filter((value) => value.length > 0).join("\n")
        || `Subagent stopped with ${message.stopReason}.`;
}

export function narrowAgainstParent(
    child: AgentSnapshot,
    parent: AgentSnapshot | undefined,
): AgentSnapshot {
    return {
        ...child,
        ...narrowList("tools", child.tools, parent?.tools),
        ...narrowList("skills", child.skills, parent?.skills),
    };
}

function narrowList(
    key: "tools" | "skills",
    child: readonly string[] | undefined,
    parent: readonly string[] | undefined,
): Record<string, readonly string[]> {
    if (child === undefined && parent === undefined) return {};
    if (child === undefined) return { [key]: [...parent!] };
    if (parent === undefined) return { [key]: [...child] };
    return { [key]: child.filter((name) => parent.includes(name)) };
}
