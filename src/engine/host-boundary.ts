import type { ClientToolServices } from "../tools/client-tools.ts";

import type { AgentSnapshot } from "../agents/snapshot.ts";
import type { AgentDefinition } from "../agents/definition.ts";
import type { EffortPool } from "../model/effort-pool.ts";
import type { ModelFailureLedger } from "../store/model-failures.ts";
import type { SessionStore } from "../store/session-store.ts";
import type { ManagedProcessRegistry } from "../tools/process-runtime.ts";
import type { CheckSkillFile } from "../tools/runtime.ts";
import type {
    ApplyCommittedToolEffect,
    ApplyToolEffect,
    RegisteredTool,
} from "../tools/types.ts";
import type { EngineEventBus } from "./events.ts";
import type { ToolHooks } from "./hooks.ts";
import { loopCompactionState, type LoopState } from "./host-protocol.ts";
import type {
    InboundRouterHostHooks,
    LoopPolicy,
    MediateReviewDecision,
    RequestMediatedApproval,
    RunHeadlessLoopServices,
} from "./loop-services.ts";
import type { InstructionRoot } from "./memory.ts";
import type { ModelTurnSettings } from "./model-settings.ts";
import type { ApprovalMode, PermissionPreference } from "./permissions.ts";
import type { SandboxInspection } from "../sdk/sandbox.ts";
import type {
    ContextualContributionContext,
    PromptContribution,
} from "./prompt-contributions.ts";
import type { ReviewLog } from "./review-log.ts";
import type { ReviewToolCall, ToolReviewerSettings } from "./reviewer.ts";
import type { SessionCompactionOptions, TurnHaltCheck } from "./run-turn.ts";
import type { ToolResultLimits } from "./tool-result-history.ts";
import type { RequestMissingSubagentConfiguration } from "./subagent.ts";

export interface HostBoundaryOffers {
    readonly approvalModeRead: boolean;
    readonly modelSettings: boolean;
    readonly selectedAgent: boolean;
}

export interface HostOwnedObjects {
    readonly sessionStore?: SessionStore;
    readonly eventBus?: EngineEventBus;
    readonly effortPool?: EffortPool;
    readonly modelFailureLedger?: ModelFailureLedger;
    readonly reviewLog?: ReviewLog;
    readonly hooks?: ToolHooks;
    readonly processRegistry?: ManagedProcessRegistry;
    readonly clientTools?: ClientToolServices;
    readonly extensionTools?: readonly RegisteredTool[];
    readonly compaction?: SessionCompactionOptions;
    readonly toolResults?: ToolResultLimits;
    readonly router: InboundRouterHostHooks;
    readonly haltCheck?: TurnHaltCheck;
}

export interface HostBoundary {
    readonly offers: HostBoundaryOffers;
    readState(): LoopState;
    readonly loadAgents?: () => Promise<readonly AgentDefinition[]>;
    readonly updateApprovalMode?: (
        mode: ApprovalMode,
    ) => Promise<ApprovalMode | undefined>;
    readonly reviewToolCall?: ReviewToolCall;
    readonly mediateReviewDecision?: MediateReviewDecision;
    readonly requestMediatedApproval?: RequestMediatedApproval;
    readonly relayToolApproval?: import("./subagent.ts").ChildToolApprovalRelay;
    readonly applyToolEffect?: ApplyToolEffect;
    readonly applyHostToolEffect?: ApplyToolEffect;
    readonly requestMissingSubagentConfiguration?:
        RequestMissingSubagentConfiguration;
    readonly applyCommittedToolEffect?: ApplyCommittedToolEffect;
    readonly loadContextualContributions?: (
        instructionRoot: InstructionRoot,
        allowedSkills?: readonly string[],
        context?: ContextualContributionContext,
    ) => Promise<readonly PromptContribution[]>;
    readonly checkSkillFile?: CheckSkillFile;
    /** The process's sandbox state, for the `/permissions` line. */
    readonly readSandboxInspection?: () => SandboxInspection;
    readonly owned: HostOwnedObjects;
}

export function createLocalHostBoundary(
    services: RunHeadlessLoopServices,
): HostBoundary {
    const readPolicy = (): LoopPolicy => services.readPolicy?.() ?? {};
    const state: LoopState = {
        get policy(): LoopPolicy {
            return readPolicy();
        },
        get modelSettings(): ModelTurnSettings | undefined {
            return services.readModelSettings?.();
        },
        get subagentWindowSettings() {
            const settings = services.readSubagentWindowSettings?.();
            if (settings === undefined) return undefined;
            return settings.contextLimit === services.readModelSettings?.()?.contextLimit
                ? undefined
                : settings;
        },
        get selectedAgent(): AgentSnapshot | undefined {
            return services.readSelectedAgent?.();
        },
        get approvalMode(): ApprovalMode | undefined {
            return services.readApprovalMode?.();
        },
        get permissionPreferences(): readonly PermissionPreference[] {
            return services.readPermissionPreferences?.() ?? [];
        },
        get reviewer(): ToolReviewerSettings | undefined {
            return services.readReviewer?.() ?? readPolicy().reviewer;
        },
        get compaction() {
            return loopCompactionState(services.compaction?.rungs[0].diagnostics);
        },
    };
    return {
        offers: {
            approvalModeRead: services.readApprovalMode !== undefined,
            modelSettings: services.readModelSettings !== undefined,
            selectedAgent: services.readSelectedAgent !== undefined,
        },
        readState: () => state,
        ...(services.loadAgents === undefined ? {} : {
            loadAgents: services.loadAgents,
        }),
        ...(services.readSandboxInspection === undefined ? {} : {
            readSandboxInspection: services.readSandboxInspection,
        }),
        ...(services.updateApprovalMode === undefined
            ? {}
            : { updateApprovalMode: services.updateApprovalMode }),
        ...(services.reviewToolCall === undefined
            ? {}
            : { reviewToolCall: services.reviewToolCall }),
        ...(services.mediateReviewDecision === undefined
            ? {}
            : { mediateReviewDecision: services.mediateReviewDecision }),
        ...(services.requestMediatedApproval === undefined
            ? {}
            : { requestMediatedApproval: services.requestMediatedApproval }),
        ...(services.relayToolApproval === undefined
            ? {}
            : { relayToolApproval: services.relayToolApproval }),
        ...(services.applyToolEffect === undefined
            ? {}
            : { applyToolEffect: services.applyToolEffect }),
        ...(services.requestMissingSubagentConfiguration === undefined
            ? {}
            : {
                requestMissingSubagentConfiguration:
                    services.requestMissingSubagentConfiguration,
            }),
        ...(services.applyCommittedToolEffect === undefined
            ? {}
            : { applyCommittedToolEffect: services.applyCommittedToolEffect }),
        ...(services.loadContextualContributions === undefined ? {} : {
            loadContextualContributions: services.loadContextualContributions,
        }),
        ...(services.checkSkillFile === undefined
            ? {}
            : { checkSkillFile: services.checkSkillFile }),
        owned: {
            clientTools: services.clientTools,
            ...(services.sessionStore === undefined
                ? {}
                : { sessionStore: services.sessionStore }),
            ...(services.eventBus === undefined
                ? {}
                : { eventBus: services.eventBus }),
            ...(services.effortPool === undefined
                ? {}
                : { effortPool: services.effortPool }),
            ...(services.modelFailureLedger === undefined
                ? {}
                : { modelFailureLedger: services.modelFailureLedger }),
            ...(services.reviewLog === undefined
                ? {}
                : { reviewLog: services.reviewLog }),
            ...(services.hooks === undefined ? {} : { hooks: services.hooks }),
            ...(services.processRegistry === undefined
                ? {}
                : { processRegistry: services.processRegistry }),
            ...(services.extensionTools === undefined
                ? {}
                : { extensionTools: services.extensionTools }),
            ...(services.toolResults === undefined
                ? {}
                : { toolResults: services.toolResults }),
            get compaction() {
                return services.compaction;
            },
            router: services.router ?? {},
            ...(services.haltCheck === undefined
                ? {}
                : { haltCheck: services.haltCheck }),
        },
    };
}
