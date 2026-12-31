import { randomUUID } from "node:crypto";
import { isAbsolute, relative, sep } from "node:path";

import { AsyncQueue } from "./async-queue.ts";
import { isBroadUnknownBashPredicate, isPermissionGrantProposal, isPermissionPredicate } from "./permission-grants.ts";
import { TurnWorkClock } from "./turn-work-clock.ts";
import {
    closeTurnMessageSlot,
    openTurnMessageSlot,
    TURN_MESSAGE_STATE,
    type TurnMessageState,
} from "./turn-message-slot.ts";
import type {
    ConfigurationRequiredUiRequest,
    ConfigurationRequiredUiResponse,
    EngineEventBus,
    PoolAdmissionVerdict,
    ToolApprovalDenyCause,
    ToolApprovalUiResponse,
    UserQuestionChoice,
    UserQuestionUiRequest,
    UserQuestionUiResponse,
} from "./events.ts";
import type {
    SessionFolderCommand,
    SessionFolderControl,
    SessionFolderReplyUpdate,
    SessionFolderResult,
    AgentUpdate,
    OneshotCommand,
    OneshotMessage,
    OneshotRejectedUpdate,
    OneshotResultUpdate,
    PromptCommand,
    SessionNameReplyUpdate,
    UiResponseCommand,
} from "./protocol.ts";
import {
    isTimelineCommand,
    normalizeApprovalNotes,
    type TimelineCommand,
} from "./protocol.ts";
import type { EngineCommand } from "./timeline-control.ts";
import type { DeliveryDiscardReason } from "./host-protocol.ts";
import type {
    ModelSettingsPatch,
    ModelTurnSettings,
} from "./model-settings.ts";
import type { MessageChannel } from "./message-channel.ts";
import type { HookToolCall } from "../sdk/hooks.ts";
import type {
    ApprovalMode,
    PermissionGrantProposal,
    PermissionInspection,
    PermissionPredicate,
    PermissionPreference,
} from "./permissions.ts";
import type { ModelMessage, StopCause } from "../model/types.ts";
import type { SessionSettingOrigin } from "../store/session-store.ts";
import type { PromptQueueState } from "./prompt-queue.ts";

export interface SessionModelSettingsResult {
    readonly settings: ModelTurnSettings;
    readonly origin: SessionSettingOrigin;
}

export interface SelectedAgentResult {
    readonly name: string;
    readonly tools?: readonly string[];
    readonly skills?: readonly string[];
    readonly posture?: string;
    readonly notice?: string;
}

export const PERMISSION_SYNC_WARNING =
    "The permission change took effect, but synchronizing it failed.";

// The abort reason when a queue release stops the active turn.
export class TurnSteeredError extends Error {
    constructor() {
        super("Turn steered");
        this.name = "TurnSteeredError";
    }
}

export class TurnHaltedError extends Error {
    constructor(reason: string, readonly stopCause: StopCause) {
        super(reason);
        this.name = "TurnHaltedError";
    }
}

export class PermissionModeSyncError extends Error {
    readonly mode: ApprovalMode;

    constructor(mode: ApprovalMode, cause?: unknown) {
        super(PERMISSION_SYNC_WARNING);
        this.name = "PermissionModeSyncError";
        this.mode = mode;
        if (cause instanceof Error) {
            this.cause = cause;
        }
    }
}

function appliedPermissionModeAfterError(
    requested: ApprovalMode,
    error: unknown,
    readApprovalMode: (() => ApprovalMode) | undefined,
): ApprovalMode | undefined {
    if (error instanceof PermissionModeSyncError) {
        return error.mode;
    }
    const current = readApprovalMode?.();
    return current === requested ? current : undefined;
}

function authorityWarning(options: ToolApprovalOptions): string {
    const predicates = options.warningPredicates
        ?? options.permissionGrants?.map((grant) => grant.when)
        ?? [];
    const warnings: string[] = [];
    if (options.copiesSecret === true) {
        warnings.push("This copies a secret file.");
    }
    if (predicates.some((predicate) => predicate.verb === "delete")) {
        warnings.push("Deleted files don't go to the Trash.");
    }
    if (predicates.some((predicate) =>
        predicate.verb === "write"
        && (predicate.scope === "outside_workspace"
            || (predicate.scope === undefined && outsideWorkspace(predicate.path, options.workspace)))
    )) {
        warnings.push("This is outside the repo folder.");
    }
    return warnings.join(" ");
}

function outsideWorkspace(path: string | undefined, workspace: string | undefined): boolean {
    if (path === undefined || workspace === undefined || !isAbsolute(path) || !isAbsolute(workspace)) return false;
    const fromWorkspace = relative(workspace, path);
    return fromWorkspace === ".." || fromWorkspace.startsWith(`..${sep}`) || isAbsolute(fromWorkspace);
}

export interface ToolApprovalOptions {
    readonly timeoutMs: number;
    readonly signal?: AbortSignal;
    readonly onRequestId?: (requestId: string) => void;
    readonly sourceAgentId?: string;
    readonly sourceTask?: string;
    readonly permissionGrants?: readonly PermissionGrantProposal[];
    readonly warningPredicates?: readonly PermissionPredicate[];
    readonly copiesSecret?: true;
    readonly restrictedChoices?: true;
    readonly review?: {
        readonly decision: "deny";
        readonly reason: string;
        readonly riskLevel: "low" | "medium" | "high" | "critical";
        readonly model?: string;
    };
    readonly allowNotes?: false;
    readonly pendingLimit?: { readonly key: string; readonly max: number };
    readonly workspace?: string;
    readonly chat?: boolean;
}

export interface ParentApprovalAnswer {
    readonly sessionId: string;
    readonly requestId: string;
    readonly decision: "allow_once" | "deny";
}

export interface ToolApprovalAllowed {
    readonly behavior: "allow";
    readonly parentApprovalAnswer?: ParentApprovalAnswer;
}

export interface ToolApprovalDenied {
    readonly behavior: "deny";
    readonly parentApprovalAnswer?: ParentApprovalAnswer;
    readonly reason: string;
    readonly cause?: ToolApprovalDenyCause;
    /** What the person typed with the denial, already normalized. */
    readonly notes?: string;
}

export type ToolApprovalResult = ToolApprovalAllowed | ToolApprovalDenied;

interface PendingApproval {
    readonly resolve: (result: ToolApprovalResult) => void;
    readonly timer: ReturnType<typeof setTimeout>;
    readonly turnClock?: TurnWorkClock;
    readonly signal?: AbortSignal;
    readonly onAbort?: () => void;
    readonly permissionGrants?: readonly PermissionGrantProposal[];
    readonly restrictedChoices?: true;
    readonly allowNotes?: false;
    readonly pendingLimitKey?: string;
    standingGrantWrite?: boolean;
}

export interface UserQuestionOptions {
    readonly signal?: AbortSignal;
    readonly outOfBand?: true;
}

export interface UserQuestionSelected {
    readonly outcome: "selected";
    readonly choice: UserQuestionChoice;
    readonly notes?: string;
}

export interface UserQuestionCancelled {
    readonly outcome: "cancelled";
}

export interface UserQuestionCustom {
    readonly outcome: "custom";
    readonly text: string;
}

export type UserQuestionResult =
    | UserQuestionSelected
    | UserQuestionCustom
    | UserQuestionCancelled;

interface PendingQuestion {
    readonly request: UserQuestionUiRequest;
    readonly resolve: (result: UserQuestionResult) => void;
    readonly turnClock?: TurnWorkClock;
    readonly signal?: AbortSignal;
    readonly onAbort?: () => void;
}

export type ConfigurationRequiredResult =
    ConfigurationRequiredUiResponse["outcome"];

interface PendingConfigurationRequired {
    readonly resolve: (result: ConfigurationRequiredResult) => void;
    readonly turnClock?: TurnWorkClock;
    readonly signal?: AbortSignal;
    readonly onAbort?: () => void;
}

export interface InboundPrompt extends PromptCommand {
    readonly toolOwner?: string;
    readonly queuedPromptId?: string;
}

export interface InboundTurn {
    readonly prompt: InboundPrompt;
    readonly additionalPrompts?: readonly InboundPrompt[];
    readonly signal: AbortSignal;
    readonly modelSettings?: ModelTurnSettings;
    readonly triggeredByDelivery?: true;
    readonly userInvokedSkill?: string;
}

interface QueuedTurnContext {
    readonly modelSettings?: ModelTurnSettings;
}

interface QueuedPrompt extends QueuedTurnContext {
    readonly prompt: InboundPrompt;
    readonly triggeredByDelivery?: never;
    readonly select?: never;
    readonly skillInvocation?: never;
    readonly userInvokedSkill?: string;
}

interface QueuedDeliveryTurn extends QueuedTurnContext {
    readonly prompt?: never;
    readonly triggeredByDelivery: true;
    readonly select?: never;
    readonly skillInvocation?: never;
    /** Runs as its own turn, and the held prompts follow it. */
    readonly aheadOfHeld?: true;
}

interface QueuedSelect extends Partial<QueuedTurnContext> {
    readonly select: { readonly requestId: string; readonly name: string };
    readonly prompt?: never;
    readonly triggeredByDelivery?: never;
    readonly skillInvocation?: never;
}

interface QueuedSkillInvocation extends QueuedTurnContext {
    readonly skillInvocation: {
        readonly toolOwner?: string;
        readonly requestId: string;
        readonly name: string;
        readonly argumentsText: string;
    };
    readonly prompt?: never;
    readonly triggeredByDelivery?: never;
    readonly select?: never;
}

type QueuedTurn =
    | QueuedPrompt
    | QueuedDeliveryTurn
    | QueuedSelect
    | QueuedSkillInvocation;

type QueueReleaseMode = "direct" | "automatic" | "one" | "all";

interface QueueRelease {
    readonly id: number;
    readonly mode: QueueReleaseMode;
    readonly boundary: QueuedTurn;
}

interface ActiveQueueTurn {
    readonly releaseId: number;
    readonly final: boolean;
    readonly queuedPrompt: boolean;
    readonly modelSettings?: ModelTurnSettings;
    readonly aheadOfHeld: boolean;
}

export type InboundTurnOutcome = "completed" | "aborted" | "failed";

export interface InboundCommandRouterOptions {
    readonly appendQueuedPrompt?: (id: string, prompt: PromptCommand) => Promise<void>;
    readonly removeQueuedPrompt?: (id: string) => Promise<void>;
    readonly appendHarnessMessage?: (
        text: string,
        tone: "primary" | "soft" | "error",
    ) => Promise<void>;
    readonly appendContext?: (
        messages: readonly ModelMessage[],
        harnessMessage: {
            readonly text: string;
            readonly tone: "primary" | "soft" | "error";
        },
    ) => Promise<void>;
    readonly hasPendingDeliveryTurn?: () => boolean | Promise<boolean>;
    readonly onDeliveryTurnDiscarded?: (reason: DeliveryDiscardReason) => void;
    readonly readModelSettings?: () => ModelTurnSettings;
    readonly updateModelSettings?: (
        patch: ModelSettingsPatch,
    ) => Promise<ModelTurnSettings | undefined>;
    readonly updateSessionModelSettings?: (
        patch: ModelSettingsPatch,
    ) => Promise<SessionModelSettingsResult | undefined>;
    readonly readSessionModelSettingsHistory?: () => readonly {
        readonly settings: ModelTurnSettings;
        readonly origin: SessionSettingOrigin;
        readonly timestamp: string;
    }[] | Promise<readonly { readonly settings: ModelTurnSettings; readonly origin: SessionSettingOrigin; readonly timestamp: string }[]>;
    readonly readApprovalModeOrigin?: () => SessionSettingOrigin | undefined;
    readonly updateSessionPermissionMode?: (
        mode: ApprovalMode,
    ) => Promise<ApprovalMode | undefined>;
    readonly selectAgent?: (
        name: string,
    ) => Promise<SelectedAgentResult | undefined>;
    readonly listCustomizationSources?: () => Promise<import("../customize/types.ts").CustomizationCatalog>;
    readonly listAgents?: () => Promise<{
        readonly selected: string;
        readonly agents: readonly {
            readonly name: string;
            readonly description?: string;
            readonly scope: "project" | "user" | "system" | "extension" | "plugin";
            readonly writable: boolean;
            readonly plugin?: string;
            readonly tools?: readonly string[];
            readonly skills?: readonly string[];
            readonly posture?: string;
            readonly subagentAssignment?: string;
            readonly defaultPair?: {
                readonly name: string;
                readonly effort?: string;
            };
        }[];
        readonly notices: readonly string[];
    }>;
    readonly listSkills?: () => Promise<{
        readonly skills: readonly {
            readonly name: string;
            readonly description: string;
            readonly disableModelInvocation: boolean;
        }[];
        readonly warnings: readonly string[];
    }>;
    readonly invokeSkill?: (name: string) => Promise<
        | { readonly allowed: true }
        | { readonly allowed: false; readonly reason: string }
    >;
    readonly updateAgentDefaultPair?: (
        name: string,
        pair: { readonly name: string; readonly effort?: string } | null,
    ) => Promise<string | undefined>;
    readonly poolAdd?: (
        entry: { readonly provider: string; readonly model: string },
        onStep: (step: {
            readonly step: string;
            readonly label: string;
            readonly status: "running" | "passed" | "failed" | "skipped";
            readonly detail?: string;
        }) => void,
        options?: { readonly verify?: boolean },
    ) => Promise<{
        readonly verdict: PoolAdmissionVerdict;
        readonly reason?: string;
        readonly statusCode?: number;
        readonly settings?: ModelTurnSettings;
    }>;
    readonly poolRemove?: (
        entry: { readonly provider: string; readonly model: string },
    ) => Promise<ModelTurnSettings | undefined>;
    readonly poolName?: (
        entry: { readonly provider: string; readonly model: string },
        name: string | null,
    ) => Promise<ModelTurnSettings | undefined>;
    readonly poolMove?: (
        entry: { readonly provider: string; readonly model: string },
        delta: number,
    ) => Promise<ModelTurnSettings | undefined>;
    readonly refreshCatalog?: (
        provider: string,
    ) => Promise<ModelTurnSettings | undefined>;
    readonly readApprovalMode?: () => ApprovalMode;
    readonly readPermissionInspection?: () => PermissionInspection | undefined;
    readonly updateApprovalMode?: (
        mode: ApprovalMode,
    ) => Promise<ApprovalMode | undefined>;
    readonly addPermissionPreference?: (
        when: PermissionPredicate,
    ) => Promise<PermissionPreference | undefined>;
    readonly removePermissionPreference?: (id: string) => Promise<boolean>;
    readonly sessionFolders?: SessionFolderControl;
    readonly sendSessionFolderReply?: (
        ownerId: string,
        reply: SessionFolderReplyUpdate,
    ) => void;
    readonly updateSessionName?: (
        name: string | null,
    ) => Promise<string | null | undefined>;
    readonly oneshot?: (
        request: {
            readonly provider?: string;
            readonly model: string;
            readonly reasoningEffort?: string;
            readonly systemPrompt?: string;
            readonly messages: readonly OneshotMessage[];
            readonly maxTokens?: number;
        },
        signal: AbortSignal,
    ) => Promise<{
        readonly text: string;
        readonly model: string;
        readonly provider?: string;
    }>;
    readonly sendOneshotReply?: (
        ownerId: string,
        reply: OneshotResultUpdate | OneshotRejectedUpdate,
    ) => void;
    readonly sendSessionNameReply?: (
        ownerId: string,
        reply: SessionNameReplyUpdate,
    ) => void;
    readonly addPermissionGrants?: (
        grants: readonly PermissionGrantProposal[],
    ) => Promise<void>;
    readonly removePermissionGrant?: (id: string) => Promise<boolean>;
    readonly compactNow?: (
        turnActive: boolean,
        signal?: AbortSignal,
    ) => Promise<void>;
    readonly handleTimelineCommand?: (
        ownerId: string,
        command: TimelineCommand,
    ) => Promise<void>;
    readonly detachTimelineOwner?: (ownerId: string) => void;
}

export class InboundCommandRouter {
    readonly [TURN_MESSAGE_STATE]: TurnMessageState = {};
    private readonly queuedTurns: QueuedTurn[] = [];
    private readonly turnAvailable = new AsyncQueue<true>();
    private readonly pendingApprovals = new Map<string, PendingApproval>();
    private readonly pendingQuestions = new Map<string, PendingQuestion>();
    private readonly pendingConfigurations = new Map<
        string,
        PendingConfigurationRequired
    >();
    private activeTurnClock: TurnWorkClock | undefined;
    private waitingForPrompt = false;
    private activeTurn: AbortController | undefined;
    private activeQueueTurn: ActiveQueueTurn | undefined;
    private claimedQueueRelease: QueueRelease | undefined;
    private claimedSwitch = false;
    private release: QueueRelease | undefined;
    private haltReason: string | undefined;
    private queuedDirectAbortId: number | undefined;
    private queuedDirectFollowUp: {
        readonly mode: "direct" | "one" | "all";
        readonly boundary: QueuedTurn;
    } | undefined;
    private resumeAfterAbort = false;
    private wakesRefused = false;
    private nextReleaseId = 1;
    private lastPromptQueueState: PromptQueueState = {
        prompts: [],
        draining: false,
    };
    private receiveFailed = false;
    private pendingPromptCount = 0;
    private deliveryTurnQueued = false;
    private askingHostForDelivery = false;
    private wakeSeenWhileAsking = false;
    private contextAppend: Promise<void> | undefined;
    private compactionAbort: AbortController | undefined;
    private compactionInFlight: Promise<void> | undefined;
    private automaticCompactionAbort: AbortController | undefined;
    private queueCleanup: Promise<void> = Promise.resolve();
    private readonly receiveAbort = new AbortController();
    private readonly receiveTask: Promise<void>;

    constructor(
        endpoint: MessageChannel<AgentUpdate, EngineCommand>,
        private readonly events: EngineEventBus,
        private readonly options: InboundCommandRouterOptions = {},
    ) {
        this.receiveTask = this.receiveCommands(endpoint).catch(() => undefined);
    }

    beginTurnTiming(clock = new TurnWorkClock()): TurnWorkClock {
        if (this.activeTurnClock !== undefined) {
            throw new Error("Turn timing is already active");
        }
        this.activeTurnClock = clock;
        return clock;
    }

    finishTurnTiming(clock: TurnWorkClock): number {
        const durationMs = clock.finish();
        if (this.activeTurnClock === clock) this.activeTurnClock = undefined;
        return durationMs;
    }

    async withPausedTurnClock<T>(work: () => Promise<T>): Promise<T> {
        const clock = this.pauseActiveTurnClock();
        try {
            return await work();
        } finally {
            clock?.resume();
        }
    }

    async startTurn(): Promise<InboundTurn> {
        if (this.waitingForPrompt || this.activeTurn !== undefined) {
            throw new Error("A turn is already pending or active");
        }

        this.waitingForPrompt = true;
        let queued: QueuedTurn;
        let claimedItem: QueuedTurn;
        let claimedRelease: QueueRelease;
        try {
            while (true) {
                while (
                    this.haltReason !== undefined
                    || this.release === undefined
                    || this.queuedTurns.length === 0
                ) {
                    await this.turnAvailable.receive();
                }
                claimedRelease = this.release;
                claimedItem = this.queuedTurns.shift()!;
                queued = claimedItem;
                this.claimedQueueRelease = claimedRelease;
                this.claimedSwitch = queued.select !== undefined;
                try {
                    const compaction = this.compactionInFlight;
                    if (compaction !== undefined) {
                        await compaction;
                    }
                    if (queued.select !== undefined) {
                        await this.applySelect(queued.select);
                        this.claimedQueueRelease = undefined;
                        this.finishNonTurnQueueItem(claimedItem, claimedRelease);
                        continue;
                    }
                    if (queued.skillInvocation !== undefined) {
                        const prompt = await this.resolveSkillInvocation(
                            queued.skillInvocation,
                            queued.modelSettings,
                        );
                        if (prompt === undefined) {
                            this.claimedQueueRelease = undefined;
                            this.finishNonTurnQueueItem(
                                claimedItem,
                                claimedRelease,
                            );
                            continue;
                        }
                        queued = prompt;
                    }
                    let proceed = queued.triggeredByDelivery !== true;
                    while (!proceed) {
                        this.wakeSeenWhileAsking = false;
                        const pending = this.options.hasPendingDeliveryTurn?.();
                        // Only a worker's answer is a promise; awaiting a plain boolean would add a yield here.
                        if (!(pending instanceof Promise)) {
                            proceed = pending !== false;
                            break;
                        }
                        this.askingHostForDelivery = true;
                        try {
                            proceed = (await pending) !== false;
                        } finally {
                            this.askingHostForDelivery = false;
                        }
                        // A wake that arrived during the question may be for an entry the answer predates.
                        if (proceed || !this.wakeSeenWhileAsking) break;
                    }
                    if (proceed) {
                        if (queued.triggeredByDelivery === true) {
                            this.deliveryTurnQueued = false;
                        }
                        break;
                    }
                    this.deliveryTurnQueued = false;
                } finally {
                    this.pendingPromptCount -= 1;
                }
                this.options.onDeliveryTurnDiscarded?.("empty");
                this.claimedQueueRelease = undefined;
                this.finishNonTurnQueueItem(claimedItem, claimedRelease);
            }
        } finally {
            this.waitingForPrompt = false;
        }
        const additionalPrompts: InboundPrompt[] = [];
        if (
            claimedItem.prompt !== undefined
            && claimedRelease.mode === "all"
        ) {
            const boundaryIndex = this.queuedTurns.indexOf(
                claimedRelease.boundary,
            );
            if (boundaryIndex >= 0) {
                const claimedSnapshot = this.queuedTurns.splice(
                    0,
                    boundaryIndex + 1,
                );
                const retainedControls: QueuedTurn[] = [];
                for (const next of claimedSnapshot) {
                    if (next.prompt === undefined) {
                        retainedControls.push(next);
                        continue;
                    }
                    this.pendingPromptCount -= 1;
                    additionalPrompts.push(next.prompt);
                }
                this.queuedTurns.unshift(...retainedControls);
            }
        }

        const controller = new AbortController();
        this.activeTurn = controller;
        openTurnMessageSlot(this, controller.signal);
        this.activeQueueTurn = {
            releaseId: claimedRelease.id,
            final: claimedRelease.mode === "all"
                && claimedItem.prompt !== undefined
                ? true
                : claimedRelease.boundary === claimedItem,
            queuedPrompt: claimedItem.prompt !== undefined,
            aheadOfHeld: claimedItem.triggeredByDelivery === true && claimedItem.aheadOfHeld === true,
            ...(queued.modelSettings === undefined
                ? {}
                : { modelSettings: queued.modelSettings }),
        };
        this.claimedQueueRelease = undefined;
        if (this.queuedDirectAbortId === claimedRelease.id) {
            this.queuedDirectAbortId = undefined;
            const followUp = this.queuedDirectFollowUp;
            this.queuedDirectFollowUp = undefined;
            if (followUp !== undefined) this.resumeAfterAbort = false;
            this.release = followUp === undefined
                ? undefined
                : this.newRelease(followUp.mode, followUp.boundary);
            controller.abort(followUp === undefined || followUp.mode === "direct"
                ? new Error("Turn aborted before it started")
                : new TurnSteeredError());
        }
        this.emitPromptQueue();
        const context = {
            signal: controller.signal,
            ...(queued.modelSettings === undefined
                ? {}
                : { modelSettings: queued.modelSettings }),
        };
        return queued.triggeredByDelivery === true
            ? {
                ...context,
                prompt: { type: "prompt", content: "" },
                triggeredByDelivery: true,
            }
            : {
                ...context,
                prompt: queued.prompt,
                ...(additionalPrompts.length === 0
                    ? {}
                    : { additionalPrompts }),
                ...(queued.userInvokedSkill === undefined
                    ? {}
                    : { userInvokedSkill: queued.userInvokedSkill }),
            };
    }

    finishTurn(outcome?: InboundTurnOutcome): void {
        closeTurnMessageSlot(this);
        if (this.activeTurn === undefined || this.activeQueueTurn === undefined) {
            throw new Error("No turn is active");
        }
        const active = this.activeQueueTurn;
        const terminal = outcome
            ?? (this.activeTurn.signal.aborted ? "aborted" : "completed");
        this.activeTurn = undefined;
        this.activeQueueTurn = undefined;

        if (this.release?.id !== active.releaseId) {
            this.emitPromptQueue();
            this.signalTurnAvailable();
            return;
        }

        if (terminal !== "completed") {
            this.release = undefined;
            // A wake or control queued during the turn cannot run now, and it would hold every later prompt.
            this.discardHeldTurns(undefined);
        } else if (active.final) {
            this.finishRelease();
        }
        this.emitPromptQueue();
        this.signalTurnAvailable();
    }

    // Prompts may pass held controls, as they would at a turn boundary; they never pass an earlier prompt that has to wait.
    takeHeldPrompts(
        accepts: (prompt: PromptCommand) => boolean,
    ): readonly InboundPrompt[] {
        const active = this.activeQueueTurn;
        if (
            this.activeTurn === undefined
            || active === undefined
            || this.activeTurn.signal.aborted
            || active.aheadOfHeld
            || this.queuedDirectAbortId !== undefined
            || this.queuedDirectFollowUp !== undefined
        ) {
            return [];
        }
        const boundaryIndex = this.release === undefined
            ? -1
            : this.queuedTurns.indexOf(this.release.boundary);
        const taken: InboundPrompt[] = [];
        const kept: QueuedTurn[] = [];
        let blocked = false;
        for (const [index, queued] of this.queuedTurns.entries()) {
            if (index <= boundaryIndex || queued.prompt === undefined) {
                kept.push(queued);
                continue;
            }
            if (
                !blocked
                && sameTurnModel(queued.modelSettings, active.modelSettings)
                && accepts(queued.prompt)
            ) {
                taken.push(queued.prompt);
                continue;
            }
            blocked = true;
            kept.push(queued);
        }
        if (taken.length === 0) return [];
        this.queuedTurns.splice(0, this.queuedTurns.length, ...kept);
        this.pendingPromptCount -= taken.length;
        this.emitPromptQueue();
        return taken;
    }

    private enqueueTurn(queued: QueuedTurn): void {
        // An agent switch is not the user asking for work.
        if (queued.prompt !== undefined || queued.skillInvocation !== undefined) this.wakesRefused = false;
        if (this.haltReason !== undefined && queued.prompt !== undefined) {
            this.noteNotStarted(this.haltReason);
            return;
        }
        if (
            this.resumeAfterAbort
            && this.queuedDirectAbortId !== undefined
            && this.queuedDirectFollowUp === undefined
            && queued.prompt !== undefined
        ) {
            this.queuedDirectFollowUp = {
                mode: "direct",
                boundary: queued,
            };
            this.resumeAfterAbort = false;
        }
        const startsDirectly = this.activeTurn === undefined
            || (this.resumeAfterAbort && this.activeTurn.signal.aborted);
        const opensTurn = startsDirectly
            && this.release === undefined
            && this.queuedTurns.length === 0;
        this.queuedTurns.push(queued);
        this.pendingPromptCount += 1;
        if (opensTurn) {
            this.release = this.newRelease("direct", queued);
            this.resumeAfterAbort = false;
        } else if (queued.prompt !== undefined) {
            this.events.emit({
                type: "prompt_queued",
                content: queued.prompt.content,
            });
        }
        this.emitPromptQueue();
        this.signalTurnAvailable();
    }

    // The release then passes to each held prompt in turn.
    private enqueueAheadOfHeld(queued: QueuedDeliveryTurn): void {
        this.queuedTurns.unshift(queued);
        this.pendingPromptCount += 1;
        this.release = this.newRelease("direct", queued);
        this.emitPromptQueue();
        this.signalTurnAvailable();
    }

    // Visible in the queue, and run with the other held prompts.
    private holdPrompt(queued: QueuedPrompt): void {
        this.queuedTurns.push(queued);
        this.pendingPromptCount += 1;
        this.resumeAfterAbort = false;
        this.events.emit({ type: "prompt_queued", content: queued.prompt.content });
        this.emitPromptQueue();
    }

    private releaseQueuedPrompts(mode: "one" | "all", ifHeld = false): void {
        if (ifHeld && (
            this.queuedDirectAbortId !== undefined
            || this.queuedDirectFollowUp !== undefined
            || (this.release !== undefined && this.release.mode !== "direct")
            || (this.release?.mode === "direct" && this.activeTurn === undefined)
        )) return;
        if (
            this.queuedDirectFollowUp?.mode === "one"
            || this.queuedDirectFollowUp?.mode === "all"
            || (
                (this.release?.mode === "one" || this.release?.mode === "all")
                && !this.releasedPromptActive()
            )
        ) {
            return;
        }
        const directBoundaryIndex = this.release?.mode === "direct"
            ? this.queuedTurns.indexOf(this.release.boundary)
            : -1;
        const promptIndices = this.queuedTurns.flatMap((queued, index) =>
            queued.prompt !== undefined && index > directBoundaryIndex
                ? [index]
                : []
        );
        if (promptIndices.length === 0) {
            if (ifHeld) return;
            this.events.emit({
                type: "notice",
                key: "queue_release_empty",
                count: 1,
            });
            return;
        }
        const boundaryIndex = mode === "all"
            ? this.queuedTurns.length - 1
            : (promptIndices[1] ?? this.queuedTurns.length) - 1;
        const boundary = this.queuedTurns[boundaryIndex]!;
        this.wakesRefused = false;

        const queuedDirect = this.activeTurn === undefined
            && this.release?.mode === "direct"
            && (
                directBoundaryIndex >= 0
                || this.claimedQueueRelease?.id === this.release.id
            );
        if (queuedDirect) {
            this.queuedDirectAbortId = this.release!.id;
            this.queuedDirectFollowUp = { mode, boundary };
            this.resumeAfterAbort = false;
            this.emitPromptQueue();
            this.events.emit({ type: "abort_requested" });
            this.signalTurnAvailable();
            return;
        }

        this.release = this.newRelease(mode, boundary);
        this.resumeAfterAbort = false;
        this.emitPromptQueue();
        if (!ifHeld && this.activeTurn !== undefined) {
            this.events.emit({ type: "abort_requested" });
            this.activeTurn.abort(new TurnSteeredError());
        }
        this.signalTurnAvailable();
    }

    private async withdrawQueuedPrompt(requestId: string): Promise<void> {
        const { boundaryIndex, directBoundaryIndex } = this.queueBoundaries();
        const floor = Math.max(boundaryIndex, directBoundaryIndex);
        let index = this.queuedTurns.length - 1;
        while (index > floor && this.queuedTurns[index]!.prompt === undefined) {
            index -= 1;
        }
        if (index <= floor) {
            this.events.emit({
                type: "notice",
                key: "queue_withdraw_empty",
                count: 1,
                requestId,
            });
            return;
        }
        const [withdrawn] = this.queuedTurns.splice(index, 1);
        const prompt = withdrawn!.prompt!;
        try {
            if (prompt.queuedPromptId !== undefined) {
                await this.options.removeQueuedPrompt?.(prompt.queuedPromptId);
            }
        } catch {
            this.queuedTurns.splice(Math.min(index, this.queuedTurns.length), 0, withdrawn!);
            this.events.emit({
                type: "notice", key: "queue_withdraw_failed", count: 1,
                requestId,
                text: "Could not recall the queued prompt.",
            });
            return;
        }
        this.pendingPromptCount -= 1;
        this.emitPromptQueue();
        this.events.emit({
            type: "prompt_withdrawn",
            requestId,
            content: prompt.content,
            ...(prompt.attachmentIds === undefined
                ? {}
                : { attachmentIds: [...prompt.attachmentIds] }),
            ...(prompt.forwarded === undefined
                ? {}
                : {
                    forwarded: {
                        content: prompt.forwarded.content,
                        from: prompt.forwarded.from,
                        ...(prompt.forwarded.attachmentIds === undefined
                            ? {}
                            : { attachmentIds: [...prompt.forwarded.attachmentIds] }),
                    },
                }),
            ...(prompt.sourceAgentId === undefined
                ? {}
                : { sourceAgentId: prompt.sourceAgentId }),
        });
    }

    // Stops the active turn and every queued prompt until clearHalt. Held prompts are dropped, not replayed.
    halt(reason: string, stopCause?: StopCause): void {
        if (this.haltReason !== undefined) return;
        this.haltReason = reason;
        const droppedPrompts = this.queuedTurns.flatMap((queued) => queued.prompt === undefined ? [] : [queued.prompt]);
        const dropped = droppedPrompts.length;
        this.scheduleQueueCleanup(droppedPrompts);
        this.queuedTurns.splice(0, this.queuedTurns.length);
        this.pendingPromptCount -= dropped;
        this.deliveryTurnQueued = false;
        this.release = undefined;
        this.claimedQueueRelease = undefined;
        this.queuedDirectAbortId = undefined;
        this.queuedDirectFollowUp = undefined;
        this.resumeAfterAbort = false;
        for (const requestId of this.pendingApprovals.keys()) {
            this.finishApproval(requestId, { behavior: "deny", reason });
        }
        for (const requestId of this.pendingQuestions.keys()) {
            this.finishQuestion(requestId, { outcome: "cancelled" });
        }
        for (const requestId of this.pendingConfigurations.keys()) {
            this.finishConfigurationRequired(requestId, "unavailable");
        }
        for (let index = 0; index < dropped; index += 1) {
            this.noteNotStarted(reason);
        }
        if (this.activeTurn !== undefined && stopCause === undefined) {
            this.noteStopped(reason);
        }
        this.activeTurn?.abort(stopCause === undefined
            ? new Error(reason)
            : new TurnHaltedError(reason, stopCause));
        this.emitPromptQueue();
    }

    async discardQueuedPrompts(): Promise<void> {
        this.scheduleQueueCleanup(this.queuedTurns.flatMap((queued) => queued.prompt === undefined ? [] : [queued.prompt]));
        await this.queueCleanup;
    }

    async stopReceivingCommands(): Promise<void> {
        this.receiveAbort.abort();
        await this.receiveTask.catch(() => undefined);
    }

    restoreUnjoinedPrompts(prompts: readonly InboundPrompt[], modelSettings?: ModelTurnSettings): void {
        if (prompts.length === 0) return;
        this.queuedTurns.unshift(...prompts.map((prompt): QueuedPrompt => ({
            prompt,
            ...(modelSettings === undefined ? {} : { modelSettings }),
        })));
        this.pendingPromptCount += prompts.length;
        this.emitPromptQueue();
    }

    private scheduleQueueCleanup(prompts: readonly InboundPrompt[]): void {
        const ids = prompts.flatMap((prompt) => prompt.queuedPromptId === undefined ? [] : [prompt.queuedPromptId]);
        if (ids.length === 0) return;
        this.queueCleanup = this.queueCleanup.then(async () => {
            for (const id of ids) await this.options.removeQueuedPrompt?.(id);
        }).catch(() => {
            this.events.emit({
                type: "notice", key: "queue_cleanup_failed", count: 1,
                text: "Could not clear the queued prompts.",
            });
        });
    }

    clearHalt(): void {
        if (this.haltReason === undefined) return;
        this.haltReason = undefined;
        this.signalTurnAvailable();
    }

    private noteNotStarted(reason: string): void {
        void this.options.appendHarnessMessage?.(
            `Not started: ${reason}`,
            "error",
        ).catch(() => {});
    }

    private noteStopped(reason: string): void {
        void this.options.appendHarnessMessage?.(
            `Stopped: ${reason}`,
            "error",
        ).catch(() => {});
    }

    // Ends the turn running now or being prepared, and any compaction inside it. No later turn is touched.
    abortRunningTurn(): boolean {
        const claimed = this.claimedSwitch ? undefined : this.claimedQueueRelease;
        const running = this.activeTurn === undefined
            ? claimed !== undefined && this.queuedDirectAbortId !== claimed.id
            : !this.activeTurn.signal.aborted;
        if (!running) return false;
        this.abortActiveTurn(new Error("Turn aborted"));
        this.wakesRefused = true;
        return true;
    }

    abortActiveTurn(reason: Error): void {
        this.plainAbort(reason);
        this.activeTurn?.abort(reason);
    }

    private plainAbort(reason?: Error): void {
        const visibleQueuedPrompts = this.promptQueueState().prompts.length;
        const claimedTurn = this.activeTurn === undefined
            ? this.claimedQueueRelease
            : undefined;
        const queuedDirect = this.activeTurn === undefined
            && this.release?.mode === "direct"
            && (
                this.queuedTurns.includes(this.release.boundary)
                || this.claimedQueueRelease?.id === this.release.id
            );
        this.resumeAfterAbort = visibleQueuedPrompts === 0;
        this.discardHeldTurns(
            queuedDirect ? this.release!.boundary : undefined,
        );
        if (queuedDirect || claimedTurn !== undefined) {
            this.queuedDirectAbortId = claimedTurn?.id ?? this.release!.id;
            this.queuedDirectFollowUp = undefined;
            if (!queuedDirect) this.release = undefined;
            this.emitPromptQueue();
            this.events.emit({ type: "abort_requested" });
            this.compactionAbort?.abort(new Error("Compaction aborted"));
            this.signalTurnAvailable();
            return;
        }
        this.release = undefined;
        this.emitPromptQueue();

        const compaction = this.automaticCompactionAbort
            ?? this.compactionAbort;
        if (compaction !== undefined) {
            this.events.emit({ type: "abort_requested" });
            compaction.abort(new Error("Compaction aborted"));
        } else if (this.activeTurn !== undefined) {
            this.events.emit({ type: "abort_requested" });
            this.activeTurn.abort(reason ?? new Error("Turn aborted"));
        }
    }

    // A stop or failure leaves no release, so a held wake or control would never run and would hold every later prompt.
    // A dropped wake makes the host ask again; a dropped switch or skill answers its request with the reason.
    private discardHeldTurns(keep: QueuedTurn | undefined): void {
        const held = this.queuedTurns.filter(
            (queued) => queued !== keep
                && (
                    queued.triggeredByDelivery === true
                    || queued.select !== undefined
                    || queued.skillInvocation !== undefined
                ),
        );
        if (held.length === 0) return;
        let wakes = 0;
        for (const queued of held) {
            this.queuedTurns.splice(this.queuedTurns.indexOf(queued), 1);
            this.pendingPromptCount -= 1;
            if (queued.triggeredByDelivery === true) {
                wakes += 1;
                continue;
            }
            if (queued.select !== undefined) {
                this.events.emit({
                    type: "agent_rejected",
                    requestId: queued.select.requestId,
                    reason: `The turn did not finish, so the switch to ${queued.select.name} was not applied. Select it again.`,
                });
                continue;
            }
            const skill = queued.skillInvocation;
            if (skill === undefined) continue;
            this.events.emit({
                type: "skill_invocation_rejected",
                requestId: skill.requestId,
                name: skill.name,
                reason: `The turn did not finish, so /${skill.name} did not run. Run it again.`,
            });
        }
        if (wakes > 0) {
            this.deliveryTurnQueued = false;
            for (let index = 0; index < wakes; index += 1) {
                this.options.onDeliveryTurnDiscarded?.("aborted");
            }
        }
    }

    private finishNonTurnQueueItem(
        queued: QueuedTurn,
        release: QueueRelease,
    ): void {
        if (this.release?.id !== release.id || release.boundary !== queued) {
            return;
        }
        if (this.queuedDirectAbortId === release.id) {
            this.queuedDirectAbortId = undefined;
            const followUp = this.queuedDirectFollowUp;
            this.queuedDirectFollowUp = undefined;
            this.release = followUp === undefined
                ? undefined
                : this.newRelease(followUp.mode, followUp.boundary);
            this.emitPromptQueue();
            this.signalTurnAvailable();
            return;
        }
        this.finishRelease();
        this.emitPromptQueue();
        this.signalTurnAvailable();
    }

    private finishRelease(): void {
        const next = this.queuedTurns[0];
        this.release = next === undefined
            ? undefined
            : this.newRelease("automatic", next);
    }

    private releasedPromptActive(): boolean {
        return this.release !== undefined
            && this.activeQueueTurn?.releaseId === this.release.id
            && this.activeQueueTurn.queuedPrompt;
    }

    private newRelease(
        mode: QueueReleaseMode,
        boundary: QueuedTurn,
    ): QueueRelease {
        return { id: this.nextReleaseId++, mode, boundary };
    }

    private signalTurnAvailable(): void {
        if (this.release !== undefined && this.queuedTurns.length > 0) {
            this.turnAvailable.push(true);
        }
    }

    // Prompts after `boundaryIndex` are held; `directBoundaryIndex` marks the prompt that opened the turn, which the queue never shows.
    private queueBoundaries(): {
        readonly effectiveRelease: Pick<QueueRelease, "mode" | "boundary"> | undefined;
        readonly boundaryIndex: number;
        readonly directBoundaryIndex: number;
    } {
        const effectiveRelease = this.queuedDirectFollowUp ?? this.release;
        return {
            effectiveRelease,
            boundaryIndex: effectiveRelease === undefined
                ? -1
                : this.queuedTurns.indexOf(effectiveRelease.boundary),
            directBoundaryIndex: this.release?.mode === "direct"
                ? this.queuedTurns.indexOf(this.release.boundary)
                : -1,
        };
    }

    private promptQueueState(): PromptQueueState {
        const { effectiveRelease, boundaryIndex, directBoundaryIndex } =
            this.queueBoundaries();
        const releasedPromptPending = this.queuedTurns.some(
            (queued, index) => queued.prompt !== undefined
                && index > directBoundaryIndex
                && boundaryIndex >= index,
        );
        const releasedPromptActive = this.releasedPromptActive();
        return {
            prompts: this.queuedTurns.flatMap((queued, index) =>
                queued.prompt === undefined
                    || directBoundaryIndex >= index
                    ? []
                    : [{
                        content: queued.prompt.content,
                        ...(queued.prompt.attachmentIds === undefined
                            ? {}
                            : {
                                attachmentIds: [
                                    ...queued.prompt.attachmentIds,
                                ],
                            }),
                        ...(queued.prompt.forwarded === undefined
                            ? {}
                            : {
                                forwarded: {
                                    content: queued.prompt.forwarded.content,
                                    from: queued.prompt.forwarded.from,
                                    ...(queued.prompt.forwarded.attachmentIds === undefined
                                        ? {}
                                        : {
                                            attachmentIds: [
                                                ...queued.prompt.forwarded.attachmentIds,
                                            ],
                                        }),
                                },
                            }),
                        ...(queued.prompt.sourceAgentId === undefined
                            ? {}
                            : { sourceAgentId: queued.prompt.sourceAgentId }),
                        state: boundaryIndex >= index ? "released" : "held",
                    } as const]
            ),
            draining: effectiveRelease !== undefined
                && effectiveRelease.mode !== "direct"
                && (releasedPromptPending || releasedPromptActive),
        };
    }

    private emitPromptQueue(): void {
        const queue = this.promptQueueState();
        if (samePromptQueueState(queue, this.lastPromptQueueState)) return;
        this.lastPromptQueueState = queue;
        this.events.emit({
            type: "prompt_queue_changed",
            queue,
        });
    }

    async appendContext(
        messages: readonly ModelMessage[],
        harnessMessage: {
            readonly text: string;
            readonly tone: "primary" | "soft" | "error";
        },
    ): Promise<boolean> {
        if (
            this.hasPendingTurn()
            || this.contextAppend !== undefined
            || this.options.appendContext === undefined
        ) {
            return false;
        }
        const append = this.options.appendContext(
            structuredClone(messages),
            { ...harnessMessage },
        );
        this.contextAppend = append;
        try {
            await append;
            return true;
        } finally {
            if (this.contextAppend === append) {
                this.contextAppend = undefined;
            }
        }
    }

    timelineBlocked(): boolean {
        return this.activeTurn !== undefined
            || this.pendingPromptCount > 0
            || this.pendingApprovals.size > 0
            || this.pendingQuestions.size > 0
            || this.pendingConfigurations.size > 0;
    }

    ownsUiRequest(requestId: string): boolean {
        return this.pendingApprovals.has(requestId)
            || this.pendingQuestions.has(requestId)
            || this.pendingConfigurations.has(requestId);
    }

    settleToolApproval(requestId: string, result: ToolApprovalResult): boolean {
        const pending = this.pendingApprovals.get(requestId);
        if (pending === undefined || pending.standingGrantWrite === true) return false;
        this.pendingApprovals.delete(requestId);
        this.events.emit({
            type: "ui_response",
            requestId,
            response: result.behavior === "allow"
                ? { type: "tool_approval", decision: "allow_once" }
                : { type: "tool_approval", decision: "deny", ...(result.notes === undefined ? {} : { notes: result.notes }) },
        });
        this.completeApproval(requestId, pending, result);
        return true;
    }

    requestToolApproval(
        toolCall: HookToolCall,
        reason: string,
        options: ToolApprovalOptions,
        relayedWarning?: string,
    ): Promise<ToolApprovalResult> {
        if (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0) {
            throw new Error("Approval timeout must be a positive finite number");
        }
        if (this.receiveFailed) {
            return Promise.resolve(noClientDenial());
        }
        if (options.signal?.aborted) {
            return Promise.resolve(abortedDenial());
        }

        if (options.pendingLimit !== undefined) {
            const { key, max } = options.pendingLimit;
            if (key.length === 0 || !Number.isSafeInteger(max) || max <= 0) {
                return Promise.resolve(noClientDenial());
            }
            let matching = 0;
            for (const pending of this.pendingApprovals.values()) {
                if (pending.pendingLimitKey === key) matching += 1;
            }
            if (matching >= max) return Promise.resolve(noClientDenial());
        }

        const permissionGrants = options.permissionGrants?.every(isPermissionGrantProposal)
            ? options.permissionGrants
            : undefined;
        const requestId = randomUUID();
        const result = new Promise<ToolApprovalResult>((resolve) => {
            const timer = setTimeout(() => {
                this.finishApproval(requestId, {
                    behavior: "deny",
                    reason: "Tool approval timed out.",
                    cause: "timeout",
                });
            }, options.timeoutMs);
            const turnClock = this.pauseActiveTurnClock();
            const pending: PendingApproval = {
                resolve,
                timer,
                ...(turnClock === undefined ? {} : { turnClock }),
                ...(permissionGrants === undefined
                    ? {}
                    : {
                        permissionGrants: permissionGrants.map(
                            copyPermissionGrantProposal,
                        ),
                    }),
                ...(options.restrictedChoices === true
                    ? { restrictedChoices: true as const }
                    : {}),
                ...(options.allowNotes === false ? { allowNotes: false as const } : {}),
                ...(options.pendingLimit === undefined
                    ? {}
                    : { pendingLimitKey: options.pendingLimit.key }),
                ...(options.signal === undefined
                    ? {}
                    : {
                        signal: options.signal,
                        onAbort: () => {
                            this.finishApproval(requestId, abortedDenial());
                        },
                    }),
            };
            this.pendingApprovals.set(requestId, pending);
            pending.signal?.addEventListener("abort", pending.onAbort!, {
                once: true,
            });
        });

        this.events.emit({
            type: "ui_request",
            requestId,
            request: {
                type: "tool_approval",
                toolCall,
                reason,
                warning: relayedWarning ?? authorityWarning(options),
                ...(options.sourceAgentId === undefined
                    ? {}
                    : { sourceAgentId: options.sourceAgentId }),
                ...(options.sourceTask === undefined
                    ? {}
                    : { sourceTask: options.sourceTask }),
                ...(permissionGrants === undefined
                    ? {}
                    : {
                        permissionGrants: permissionGrants.map(
                            copyPermissionGrantProposal,
                        ),
                    }),
                ...(options.restrictedChoices === true
                    ? { restrictedChoices: true as const }
                    : {}),
                ...(options.review === undefined ? {} : { review: { ...options.review } }),
                ...(options.allowNotes === false ? { allowNotes: false as const } : {}),
                ...(options.workspace === undefined
                    ? {}
                    : { workspace: options.workspace }),
                ...(options.chat === true ? { chat: true as const } : {}),
            },
        });
        try {
            options.onRequestId?.(requestId);
        } catch {
            this.finishApproval(requestId, noClientDenial());
        }
        return result;
    }

    requestUserQuestion(
        request: Omit<UserQuestionUiRequest, "type">,
        options: UserQuestionOptions = {},
    ): Promise<UserQuestionResult> {
        if (this.receiveFailed || options.signal?.aborted) {
            return Promise.resolve({ outcome: "cancelled" });
        }

        const semanticRequest: UserQuestionUiRequest = {
            type: "user_question",
            question: request.question,
            choices: request.choices.map((choice) => ({ ...choice })),
            ...(request.allowCustom === undefined ? {} : { allowCustom: request.allowCustom }),
            ...(request.allowNotes === undefined ? {} : { allowNotes: request.allowNotes }),
            ...(request.customLabel === undefined ? {} : { customLabel: request.customLabel }),
            ...(options.outOfBand === true ? { outOfBand: true } : {}),
        };
        const requestId = randomUUID();
        const result = new Promise<UserQuestionResult>((resolve) => {
            const turnClock = this.pauseActiveTurnClock();
            const pending: PendingQuestion = {
                request: semanticRequest,
                resolve,
                ...(turnClock === undefined ? {} : { turnClock }),
                ...(options.signal === undefined
                    ? {}
                    : {
                        signal: options.signal,
                        onAbort: () => {
                            this.finishQuestion(requestId, {
                                outcome: "cancelled",
                            });
                        },
                    }),
            };
            this.pendingQuestions.set(requestId, pending);
            pending.signal?.addEventListener("abort", pending.onAbort!, {
                once: true,
            });
        });

        this.events.emit({
            type: "ui_request",
            requestId,
            request: semanticRequest,
        });
        return result;
    }

    requestConfigurationRequired(
        request: Omit<ConfigurationRequiredUiRequest, "type">,
        options: { readonly signal?: AbortSignal } = {},
    ): Promise<ConfigurationRequiredResult> {
        if (this.receiveFailed) return Promise.resolve("unavailable");
        if (options.signal?.aborted) return Promise.resolve("cancelled");

        const requestId = randomUUID();
        const semanticRequest: ConfigurationRequiredUiRequest = {
            type: "configuration_required",
            destination: structuredClone(request.destination),
            reason: request.reason,
            pendingAction: { ...request.pendingAction },
        };
        const result = new Promise<ConfigurationRequiredResult>((resolve) => {
            const turnClock = this.pauseActiveTurnClock();
            const pending: PendingConfigurationRequired = {
                resolve,
                ...(turnClock === undefined ? {} : { turnClock }),
                ...(options.signal === undefined ? {} : {
                    signal: options.signal,
                    onAbort: () => {
                        this.finishConfigurationRequired(requestId, "cancelled");
                    },
                }),
            };
            this.pendingConfigurations.set(requestId, pending);
            pending.signal?.addEventListener("abort", pending.onAbort!, {
                once: true,
            });
        });
        this.events.emit({
            type: "ui_request",
            requestId,
            request: semanticRequest,
        });
        return result;
    }

    private async receiveCommands(
        endpoint: MessageChannel<AgentUpdate, EngineCommand>,
    ): Promise<void> {
        try {
            while (true) {
                const command = await endpoint.receive(this.receiveAbort.signal);
                if (command.type === "owned_timeline_command") {
                    await this.options.handleTimelineCommand?.(
                        command.ownerId,
                        command.command,
                    );
                    continue;
                }
                if (command.type === "owned_oneshot_command") {
                    void this.oneshot(command.ownerId, command.command);
                    continue;
                }
                if (command.type === "owned_session_name_command") {
                    await this.updateSessionName(
                        command.ownerId,
                        command.command.requestId,
                        command.command.name,
                    );
                    continue;
                }
                if (command.type === "owned_session_folder_command") {
                    await this.changeSessionFolders(command.ownerId, command.command);
                    continue;
                }
                if (command.type === "timeline_owner_detached") {
                    this.options.detachTimelineOwner?.(command.ownerId);
                    continue;
                }
                if (command.type === "trigger_delivery_turn") {
                    await this.contextAppend;
                    // A prompt or release since the stop clears wakesRefused, and the held order then stands.
                    const answersStop = command.afterStop === true && this.wakesRefused;
                    if (command.afterStop === true) this.wakesRefused = false;
                    // A wake sent before abortRunningTurn and read after it would restart the session.
                    if (this.wakesRefused) {
                        this.options.onDeliveryTurnDiscarded?.("aborted");
                        continue;
                    }
                    if (this.deliveryTurnQueued) {
                        // Folded into the queued wake, so the host stops counting this one as running.
                        if (this.askingHostForDelivery) {
                            this.wakeSeenWhileAsking = true;
                        }
                        this.options.onDeliveryTurnDiscarded?.("folded");
                        continue;
                    }
                    this.deliveryTurnQueued = true;
                    const settings = this.options.readModelSettings?.();
                    const wake: QueuedDeliveryTurn = {
                        triggeredByDelivery: true,
                        ...(settings === undefined
                            ? {}
                            : { modelSettings: copyModelSettings(settings) }),
                    };
                    if (answersStop && this.release === undefined && this.queuedTurns.length > 0) {
                        this.enqueueAheadOfHeld({ ...wake, aheadOfHeld: true });
                    } else {
                        this.enqueueTurn(wake);
                    }
                    continue;
                }
                if (isTimelineCommand(command)) {
                    await this.options.handleTimelineCommand?.(
                        "direct-client",
                        command,
                    );
                    continue;
                }
                if (command.type === "prompt") {
                    await this.contextAppend;
                    const prompt = acceptedPrompt(command);
                    if (this.haltReason !== undefined) {
                        this.noteNotStarted(this.haltReason);
                        if (command.requestId !== undefined) this.events.emit({
                            type: "prompt_admission", requestId: command.requestId,
                            content: prompt.content, status: "rejected", reason: this.haltReason,
                        });
                        continue;
                    }
                    const settings = this.options.readModelSettings?.();
                    // A program's prompt sent before abortRunningTurn and read after it is held.
                    const held = command.byProgram === true && this.wakesRefused;
                    const queued = held
                        || this.activeTurn !== undefined
                        || this.claimedQueueRelease !== undefined
                        || this.release !== undefined
                        || this.queuedTurns.length > 0;
                    const queuedPromptId = queued && this.options.appendQueuedPrompt !== undefined
                        ? randomUUID()
                        : undefined;
                    if (queuedPromptId !== undefined) {
                        try {
                            await this.options.appendQueuedPrompt!(queuedPromptId, prompt);
                        } catch {
                            if (command.requestId !== undefined) {
                                this.events.emit({
                                    type: "prompt_admission", requestId: command.requestId,
                                    content: prompt.content, status: "rejected",
                                    reason: "Could not save the queued prompt.",
                                });
                            } else {
                                this.events.emit({
                                    type: "notice", key: "queue_save_failed", count: 1,
                                    text: "Could not save the queued prompt.",
                                });
                            }
                            continue;
                        }
                        if (this.haltReason !== undefined) {
                            await this.options.removeQueuedPrompt?.(queuedPromptId);
                        }
                    }
                    const turn: QueuedPrompt = {
                        prompt: queuedPromptId === undefined ? prompt : { ...prompt, queuedPromptId },
                        ...(settings === undefined
                            ? {}
                            : { modelSettings: copyModelSettings(settings) }),
                    };
                    if (held && this.haltReason === undefined) {
                        this.holdPrompt(turn);
                    } else {
                        this.enqueueTurn(turn);
                    }
                    if (command.requestId !== undefined) this.events.emit({
                        type: "prompt_admission", requestId: command.requestId,
                        content: prompt.content,
                        status: this.haltReason === undefined ? "accepted" : "rejected",
                        ...(this.haltReason === undefined ? {} : { reason: this.haltReason }),
                    });
                    continue;
                }

                if (command.type === "release_queued_prompts") {
                    if (command.byProgram !== true || !this.wakesRefused) {
                        this.releaseQueuedPrompts(command.mode, command.ifHeld);
                    }
                    continue;
                }

                if (command.type === "withdraw_queued_prompt") {
                    await this.withdrawQueuedPrompt(command.requestId);
                    continue;
                }

                if (command.type === "append_harness_message") {
                    try {
                        await this.options.appendHarnessMessage?.(
                            command.text,
                            command.tone,
                        );
                    } catch {
                        // The originating client already showed the line. A persistence failure must not stop later commands.
                    }
                    continue;
                }

                if (command.type === "ui_response") {
                    await this.receiveUiResponse(command);
                    continue;
                }

                if (command.type === "get_model_settings") {
                    this.sendModelSettings(command.requestId);
                    continue;
                }

                if (command.type === "update_model_settings") {
                    await this.updateModelSettings(
                        command.requestId,
                        command.patch,
                    );
                    continue;
                }

                if (command.type === "update_session_model_settings") {
                    await this.updateSessionModelSettings(
                        command.requestId,
                        command.patch,
                    );
                    continue;
                }

                if (command.type === "get_session_model_settings_history") {
                    await this.sendSessionModelSettingsHistory(command.requestId);
                    continue;
                }

                if (command.type === "select_agent") {
                    this.enqueueTurn({
                        select: {
                            requestId: command.requestId,
                            name: command.name,
                        },
                    });
                    continue;
                }

                if (command.type === "list_customization_sources") {
                    let catalog: import("../customize/types.ts").CustomizationCatalog;
                    try {
                        catalog = await this.options.listCustomizationSources?.()
                            ?? { sources: [], warnings: ["This host cannot list customization sources."] };
                    } catch (error) {
                        catalog = { sources: [], warnings: [String(error)] };
                    }
                    this.events.emit({ type: "customization_sources", requestId: command.requestId, catalog });
                    continue;
                }

                if (command.type === "list_agents") {
                    await this.listAgents(command.requestId);
                    continue;
                }

                if (command.type === "list_skills") {
                    await this.listSkills(command.requestId);
                    continue;
                }

                if (command.type === "invoke_skill") {
                    await this.contextAppend;
                    const settings = this.options.readModelSettings?.();
                    this.enqueueTurn({
                        skillInvocation: {
                            toolOwner: command.toolOwner,
                            requestId: command.requestId,
                            name: command.name,
                            argumentsText: command.argumentsText,
                        },
                        ...(settings === undefined
                            ? {}
                            : { modelSettings: copyModelSettings(settings) }),
                    });
                    continue;
                }

                if (command.type === "update_agent_default_pair") {
                    await this.updateAgentDefaultPair(
                        command.requestId,
                        command.name,
                        command.pair,
                    );
                    continue;
                }

                if (command.type === "update_session_permission_mode") {
                    await this.updateSessionPermissionMode(
                        command.requestId,
                        command.mode,
                    );
                    continue;
                }

                if (command.type === "pool_add") {
                    await this.poolAdd(command.requestId, {
                        provider: command.provider,
                        model: command.model,
                    }, command.verify === true);
                    continue;
                }

                if (command.type === "pool_remove") {
                    await this.poolRemove(command.requestId, {
                        provider: command.provider,
                        model: command.model,
                    });
                    continue;
                }

                if (command.type === "catalog_refresh") {
                    await this.refreshCatalog(
                        command.requestId,
                        command.provider,
                    );
                    continue;
                }

                if (command.type === "pool_name") {
                    await this.poolName(command.requestId, {
                        provider: command.provider,
                        model: command.model,
                    }, command.name);
                    continue;
                }

                if (command.type === "pool_move") {
                    await this.poolMove(command.requestId, {
                        provider: command.provider,
                        model: command.model,
                    }, command.delta);
                    continue;
                }

                if (command.type === "get_permissions") {
                    this.sendPermissions(command.requestId);
                    continue;
                }

                if (command.type === "update_permissions") {
                    await this.updatePermissions(command.requestId, command.mode);
                    continue;
                }

                if (command.type === "add_permission_preference") {
                    await this.addPermissionPreference(
                        command.requestId,
                        command.when,
                    );
                    continue;
                }

                if (command.type === "remove_permission_grant") {
                    await this.removePermissionGrant(
                        command.requestId,
                        command.id,
                    );
                    continue;
                }

                if (command.type === "remove_permission_preference") {
                    await this.removePermissionPreference(
                        command.requestId,
                        command.id,
                    );
                    continue;
                }

                if (command.type === "oneshot") {
                    void this.oneshot("direct-client", command);
                    continue;
                }

                if (command.type === "update_session_name") {
                    await this.updateSessionName(
                        "direct-client",
                        command.requestId,
                        command.name,
                    );
                    continue;
                }

                if (command.type === "compact") {
                    this.startCompaction(
                        this.activeTurn !== undefined
                            || this.pendingPromptCount > 0,
                    );
                    continue;
                }

                if (command.type === "abort") {
                    this.plainAbort();
                }
            }
        } catch (error) {
            this.receiveFailed = true;
            this.turnAvailable.fail(error);
            for (const requestId of this.pendingApprovals.keys()) {
                this.finishApproval(requestId, noClientDenial());
            }
            for (const requestId of this.pendingQuestions.keys()) {
                this.finishQuestion(requestId, { outcome: "cancelled" });
            }
            for (const requestId of this.pendingConfigurations.keys()) {
                this.finishConfigurationRequired(requestId, "unavailable");
            }
        }
    }

    beginAutomaticCompaction(controller: AbortController): void {
        this.automaticCompactionAbort = controller;
    }

    endAutomaticCompaction(controller: AbortController): void {
        if (this.automaticCompactionAbort === controller) {
            this.automaticCompactionAbort = undefined;
        }
    }

    private startCompaction(turnActive: boolean): void {
        if (
            this.compactionInFlight !== undefined
            || this.options.compactNow === undefined
        ) {
            return;
        }
        const controller = new AbortController();
        let work: Promise<void>;
        try {
            work = this.options.compactNow(turnActive, controller.signal);
        } catch {
            return;
        }
        const settled = work
            .catch(() => undefined)
            .finally(() => {
                if (this.compactionInFlight === settled) {
                    this.compactionInFlight = undefined;
                    this.compactionAbort = undefined;
                }
            });
        this.compactionAbort = controller;
        this.compactionInFlight = settled;
    }

    /** Re-sends the current model settings to attached clients without a request. */
    publishModelSettings(): void {
        this.sendModelSettings(randomUUID());
    }

    /** Sends one notice to attached clients without a request. */
    publishNotice(notice: {
        readonly key: string;
        readonly text: string;
    }): void {
        this.events.emit({
            type: "notice",
            key: notice.key,
            count: 1,
            text: notice.text,
        });
    }

    private sendModelSettings(requestId: string): void {
        const settings = this.options.readModelSettings?.();
        if (settings === undefined) {
            this.events.emit({
                type: "model_settings_rejected",
                requestId,
                reason: "unavailable",
            });
            return;
        }
        this.events.emit({
            type: "model_settings_changed",
            requestId,
            settings: copyModelSettings(settings),
            pending: this.hasPendingTurn(),
        });
    }

    private async updateModelSettings(
        requestId: string,
        patch: ModelSettingsPatch,
    ): Promise<void> {
        let settings: ModelTurnSettings | undefined;
        try {
            settings = await this.options.updateModelSettings?.(patch);
        } catch {
            this.events.emit({
                type: "model_settings_rejected",
                requestId,
                reason: "unavailable",
            });
            return;
        }
        if (settings === undefined) {
            this.events.emit({
                type: "model_settings_rejected",
                requestId,
                reason: this.options.updateModelSettings === undefined
                    ? "unavailable"
                    : "invalid",
            });
            return;
        }
        this.events.emit({
            type: "model_settings_changed",
            requestId,
            settings: copyModelSettings(settings),
            pending: this.hasPendingTurn(),
            ...(patch.provider !== undefined
                    || patch.model !== undefined
                    || patch.reasoningEffort !== undefined
                    || patch.contextLimit !== undefined
                ? { updatedDefaults: true as const }
                : {}),
        });
    }

    private async updateSessionModelSettings(
        requestId: string,
        patch: ModelSettingsPatch,
    ): Promise<void> {
        if (this.options.updateSessionModelSettings === undefined) {
            this.events.emit({
                type: "model_settings_rejected",
                requestId,
                reason: "unavailable",
            });
            return;
        }
        let result: SessionModelSettingsResult | undefined;
        try {
            result = await this.options.updateSessionModelSettings(patch);
        } catch {
            this.events.emit({
                type: "model_settings_rejected",
                requestId,
                reason: "unavailable",
            });
            return;
        }
        if (result === undefined) {
            this.events.emit({
                type: "model_settings_rejected",
                requestId,
                reason: "invalid",
            });
            return;
        }
        this.events.emit({
            type: "model_settings_changed",
            requestId,
            settings: copyModelSettings(result.settings),
            pending: this.hasPendingTurn(),
            updatedSession: true,
            origin: result.origin,
        });
    }

    private async applySelect(
        select: { readonly requestId: string; readonly name: string },
    ): Promise<void> {
        if (this.options.selectAgent === undefined) {
            this.events.emit({
                type: "agent_rejected",
                requestId: select.requestId,
                reason: "This host does not support agents.",
            });
            return;
        }
        const previousMode = this.options.readApprovalMode?.();
        let selected: SelectedAgentResult | undefined;
        try {
            selected = await this.options.selectAgent(select.name);
        } catch (error) {
            this.events.emit({
                type: "agent_rejected",
                requestId: select.requestId,
                reason: error instanceof Error ? error.message : String(error),
            });
            this.publishModeChangedSince(select.requestId, previousMode);
            return;
        }
        if (selected === undefined) {
            this.events.emit({
                type: "agent_rejected",
                requestId: select.requestId,
                reason: `No agent named ${select.name}`,
            });
            return;
        }
        this.events.emit({
            type: "agent_selected",
            update: { requestId: select.requestId, ...selected },
        });
        this.publishModeChangedSince(select.requestId, previousMode);
    }

    // A refused selection can still have narrowed the mode, and the client must show it.
    private publishModeChangedSince(
        requestId: string,
        previousMode: ApprovalMode | undefined,
    ): void {
        const mode = this.options.readApprovalMode?.();
        if (mode !== undefined && mode !== previousMode) {
            this.emitPermissionsChanged(requestId, mode);
        }
    }

    private async listAgents(requestId: string): Promise<void> {
        if (this.options.listAgents === undefined) {
            this.events.emit({
                type: "agent_rejected",
                requestId,
                reason: "This host does not support agents.",
            });
            return;
        }
        this.events.emit({
            type: "agent_catalog",
            update: { requestId, ...(await this.options.listAgents()) },
        });
    }

    private async listSkills(requestId: string): Promise<void> {
        if (this.options.listSkills === undefined) {
            this.events.emit({
                type: "skill_catalog",
                requestId,
                skills: [],
                warnings: ["This host does not support skill commands."],
            });
            return;
        }
        try {
            const catalog = await this.options.listSkills();
            this.events.emit({
                type: "skill_catalog",
                requestId,
                skills: catalog.skills,
                warnings: catalog.warnings,
            });
        } catch {
            this.events.emit({
                type: "skill_catalog",
                requestId,
                skills: [],
                warnings: ["Skill commands are unavailable."],
            });
        }
    }

    private async resolveSkillInvocation(
        invocation: QueuedSkillInvocation["skillInvocation"],
        modelSettings: ModelTurnSettings | undefined,
    ): Promise<QueuedPrompt | undefined> {
        const { requestId, name, argumentsText } = invocation;
        const invoke = this.options.invokeSkill;
        if (invoke === undefined) {
            this.events.emit({
                type: "skill_invocation_rejected",
                requestId,
                name,
                reason: "This host does not support skill commands.",
            });
            return undefined;
        }
        let decision: Awaited<ReturnType<typeof invoke>>;
        try {
            decision = await invoke(name);
        } catch {
            this.events.emit({
                type: "skill_invocation_rejected",
                requestId,
                name,
                reason: `/${name} is unavailable.`,
            });
            return undefined;
        }
        if (!decision.allowed) {
            this.events.emit({
                type: "skill_invocation_rejected",
                requestId,
                name,
                reason: decision.reason,
            });
            return undefined;
        }
        const prompt = `/${name}${
            argumentsText.length === 0 ? "" : ` ${argumentsText}`
        }`;
        this.events.emit({
            type: "skill_invocation_accepted",
            requestId,
            name,
            prompt,
            queued: false,
        });
        return {
            prompt: {
                type: "prompt",
                content: prompt,
                toolOwner: invocation.toolOwner,
            },
            userInvokedSkill: name,
            ...(modelSettings === undefined
                ? {}
                : { modelSettings: copyModelSettings(modelSettings) }),
        };
    }

    private async updateAgentDefaultPair(
        requestId: string,
        name: string,
        pair: { readonly name: string; readonly effort?: string } | null,
    ): Promise<void> {
        if (this.options.updateAgentDefaultPair === undefined) {
            this.events.emit({
                type: "agent_rejected",
                requestId,
                reason: "This host does not support agents.",
            });
            return;
        }
        const failure = await this.options.updateAgentDefaultPair(name, pair);
        if (failure !== undefined) {
            this.events.emit({
                type: "agent_rejected",
                requestId,
                reason: failure,
            });
            return;
        }
        await this.listAgents(requestId);
    }

    private async sendSessionModelSettingsHistory(requestId: string): Promise<void> {
        this.events.emit({
            type: "session_model_settings_history",
            requestId,
            entries: await this.options.readSessionModelSettingsHistory?.() ?? [],
        });
    }

    private async updateSessionPermissionMode(
        requestId: string,
        mode: ApprovalMode,
    ): Promise<void> {
        if (this.options.updateSessionPermissionMode === undefined) {
            this.emitPermissionsRejected(requestId, "unavailable");
            return;
        }
        let result: ApprovalMode | undefined;
        try {
            result = await this.options.updateSessionPermissionMode(mode);
        } catch (error) {
            this.replyAppliedPermissionMode(requestId, mode, error);
            return;
        }
        if (result === undefined) {
            this.emitPermissionsRejected(requestId, "invalid");
            return;
        }
        this.emitPermissionsChanged(requestId, result);
    }

    private async poolAdd(
        requestId: string,
        entry: { readonly provider: string; readonly model: string },
        verify = false,
    ): Promise<void> {
        if (this.options.poolAdd === undefined) {
            this.events.emit({
                type: "model_settings_rejected",
                requestId,
                reason: "unavailable",
            });
            return;
        }
        const result = await this.options.poolAdd(entry, (step) => {
            this.events.emit({
                type: "pool_admission_progress",
                requestId,
                step: step.step,
                label: step.label,
                status: step.status,
                ...(step.detail === undefined ? {} : { detail: step.detail }),
            });
        }, { verify });
        this.events.emit({
            type: "pool_admission_result",
            requestId,
            provider: entry.provider,
            model: entry.model,
            verdict: result.verdict,
            ...(result.reason === undefined ? {} : { reason: result.reason }),
            ...(result.statusCode === undefined
                ? {}
                : { statusCode: result.statusCode }),
        });
        if (result.settings !== undefined) {
            this.events.emit({
                type: "model_settings_changed",
                requestId,
                settings: copyModelSettings(result.settings),
                pending: this.hasPendingTurn(),
            });
        }
    }

    private async poolRemove(
        requestId: string,
        entry: { readonly provider: string; readonly model: string },
    ): Promise<void> {
        const settings = await this.options.poolRemove?.(entry);
        if (settings === undefined) {
            this.events.emit({
                type: "model_settings_rejected",
                requestId,
                reason: this.options.poolRemove === undefined
                    ? "unavailable"
                    : "invalid",
            });
            return;
        }
        this.events.emit({
            type: "model_settings_changed",
            requestId,
            settings: copyModelSettings(settings),
            pending: this.hasPendingTurn(),
        });
    }

    private async refreshCatalog(
        requestId: string,
        provider: string,
    ): Promise<void> {
        let settings: ModelTurnSettings | undefined;
        try {
            settings = await this.options.refreshCatalog?.(provider);
        } catch {
            settings = undefined;
        }
        if (settings === undefined) {
            this.events.emit({
                type: "model_settings_rejected",
                requestId,
                reason: this.options.refreshCatalog === undefined
                    ? "unavailable"
                    : "invalid",
            });
            return;
        }
        this.events.emit({
            type: "model_settings_changed",
            requestId,
            settings: copyModelSettings(settings),
            pending: this.hasPendingTurn(),
        });
    }

    private async poolName(
        requestId: string,
        entry: { readonly provider: string; readonly model: string },
        name: string | null,
    ): Promise<void> {
        const settings = await this.options.poolName?.(entry, name);
        if (settings === undefined) {
            this.events.emit({
                type: "model_settings_rejected",
                requestId,
                reason: this.options.poolName === undefined
                    ? "unavailable"
                    : "invalid",
            });
            return;
        }
        this.events.emit({
            type: "model_settings_changed",
            requestId,
            settings: copyModelSettings(settings),
            pending: this.hasPendingTurn(),
        });
    }

    private async poolMove(
        requestId: string,
        entry: { readonly provider: string; readonly model: string },
        delta: number,
    ): Promise<void> {
        const settings = await this.options.poolMove?.(entry, delta);
        if (settings === undefined) {
            this.events.emit({
                type: "model_settings_rejected",
                requestId,
                reason: this.options.poolMove === undefined
                    ? "unavailable"
                    : "invalid",
            });
            return;
        }
        this.events.emit({
            type: "model_settings_changed",
            requestId,
            settings: copyModelSettings(settings),
            pending: this.hasPendingTurn(),
        });
    }

    private hasPendingTurn(): boolean {
        return this.activeTurn !== undefined || this.pendingPromptCount > 0;
    }

    private async oneshot(
        ownerId: string,
        command: OneshotCommand,
    ): Promise<void> {
        const run = this.options.oneshot;
        if (run === undefined) {
            this.options.sendOneshotReply?.(ownerId, {
                type: "oneshot_rejected",
                requestId: command.requestId,
                reason: "This session cannot run a oneshot model call.",
            });
            return;
        }
        try {
            const result = await run({
                model: command.model,
                messages: command.messages,
                ...(command.provider === undefined
                    ? {}
                    : { provider: command.provider }),
                ...(command.reasoningEffort === undefined
                    ? {}
                    : { reasoningEffort: command.reasoningEffort }),
                ...(command.systemPrompt === undefined
                    ? {}
                    : { systemPrompt: command.systemPrompt }),
                ...(command.maxTokens === undefined
                    ? {}
                    : { maxTokens: command.maxTokens }),
            }, new AbortController().signal);
            this.options.sendOneshotReply?.(ownerId, {
                type: "oneshot_result",
                requestId: command.requestId,
                text: result.text,
                model: result.model,
                ...(result.provider === undefined
                    ? {}
                    : { provider: result.provider }),
            });
        } catch (error) {
            this.options.sendOneshotReply?.(ownerId, {
                type: "oneshot_rejected",
                requestId: command.requestId,
                reason: error instanceof Error ? error.message : String(error),
            });
        }
    }

    private async changeSessionFolders(ownerId: string, command: SessionFolderCommand): Promise<void> {
        const { requestId } = command;
        const result = await this.runFolderCommand(command)
            .catch((): SessionFolderResult => ({ ok: false, reason: "unavailable" }));
        this.options.sendSessionFolderReply?.(ownerId, result.ok
            ? { type: "session_folders", requestId, folders: result.folders }
            : { type: "session_folder_rejected", requestId, reason: result.reason });
    }

    private async runFolderCommand(command: SessionFolderCommand): Promise<SessionFolderResult> {
        const folders = this.options.sessionFolders;
        if (folders === undefined) return { ok: false, reason: "unavailable" };
        if (command.type === "add_session_folder") return folders.add(command.path);
        if (command.type === "remove_session_folder") return folders.remove(command.path);
        return { ok: true, folders: folders.list() };
    }

    private async updateSessionName(
        ownerId: string,
        requestId: string,
        requestedName: string | null,
    ): Promise<void> {
        const name = requestedName === null ? null : requestedName.trim();
        if (
            name !== null
            && (
                name.length === 0
                || name.includes("\0")
                || Buffer.byteLength(name, "utf8") > 200
            )
        ) {
            this.sendSessionNameReply(ownerId, {
                type: "session_name_rejected",
                requestId,
                reason: "invalid",
            });
            return;
        }
        let effective: string | null | undefined;
        try {
            effective = await this.options.updateSessionName?.(name);
        } catch {
            effective = undefined;
        }
        if (effective === undefined) {
            this.sendSessionNameReply(ownerId, {
                type: "session_name_rejected",
                requestId,
                reason: "unavailable",
            });
            return;
        }
        this.sendSessionNameReply(ownerId, {
            type: "session_name",
            requestId,
            name: effective,
        });
    }

    private sendSessionNameReply(
        ownerId: string,
        reply: SessionNameReplyUpdate,
    ): void {
        this.options.sendSessionNameReply?.(ownerId, reply);
    }

    private sendPermissions(requestId: string): void {
        const mode = this.options.readApprovalMode?.();
        if (mode === undefined) {
            this.emitPermissionsRejected(requestId, "unavailable");
            return;
        }
        this.emitPermissionsChanged(requestId, mode);
    }

    private emitPermissionsChanged(
        requestId: string,
        mode: ApprovalMode,
        warning?: string,
    ): void {
        const inspection = this.options.readPermissionInspection?.();
        const origin = this.options.readApprovalModeOrigin?.();
        this.events.emit({
            type: "permissions_changed",
            requestId,
            mode,
            pending: this.hasPendingTurn(),
            ...(inspection === undefined ? {} : { inspection }),
            ...(origin === undefined ? {} : { origin }),
            ...(warning === undefined ? {} : { warning }),
        });
    }

    private replyAppliedPermissionMode(
        requestId: string,
        requested: ApprovalMode,
        error: unknown,
    ): void {
        const applied = appliedPermissionModeAfterError(
            requested,
            error,
            this.options.readApprovalMode,
        );
        if (applied === undefined) {
            this.emitPermissionsRejected(requestId, "unavailable");
            return;
        }
        this.emitPermissionsChanged(
            requestId,
            applied,
            PERMISSION_SYNC_WARNING,
        );
    }

    private async updatePermissions(
        requestId: string,
        mode: ApprovalMode,
    ): Promise<void> {
        if (this.options.updateApprovalMode === undefined) {
            this.emitPermissionsRejected(requestId, "unavailable");
            return;
        }
        let effective: ApprovalMode | undefined;
        try {
            effective = await this.options.updateApprovalMode(mode);
        } catch (error) {
            this.replyAppliedPermissionMode(requestId, mode, error);
            return;
        }
        if (effective === undefined) {
            this.emitPermissionsRejected(requestId, "invalid");
            return;
        }
        this.emitPermissionsChanged(requestId, effective);
    }

    private async addPermissionPreference(
        requestId: string,
        when: PermissionPredicate,
    ): Promise<void> {
        if (!isPermissionPredicate(when) || isBroadUnknownBashPredicate(when)) {
            this.emitPermissionsRejected(requestId, "invalid");
            return;
        }
        let added: PermissionPreference | undefined;
        try {
            added = await this.options.addPermissionPreference?.(when);
        } catch {
            this.emitPermissionsRejected(requestId, "unavailable");
            return;
        }
        if (added === undefined) {
            this.emitPermissionsRejected(
                requestId,
                this.options.addPermissionPreference === undefined
                    ? "unavailable"
                    : "invalid",
            );
            return;
        }
        this.sendPermissions(requestId);
    }

    private async removePermissionGrant(
        requestId: string,
        id: string,
    ): Promise<void> {
        let removed: boolean;
        try {
            removed = await this.options.removePermissionGrant?.(id) ?? false;
        } catch {
            this.emitPermissionsRejected(requestId, "unavailable");
            return;
        }
        if (!removed) {
            this.emitPermissionsRejected(
                requestId,
                this.options.removePermissionGrant === undefined
                    ? "unavailable"
                    : "invalid",
            );
            return;
        }
        this.sendPermissions(requestId);
    }

    private async removePermissionPreference(
        requestId: string,
        id: string,
    ): Promise<void> {
        let removed: boolean;
        try {
            removed = await this.options.removePermissionPreference?.(id)
                ?? false;
        } catch {
            this.emitPermissionsRejected(requestId, "unavailable");
            return;
        }
        if (!removed) {
            this.emitPermissionsRejected(
                requestId,
                this.options.removePermissionPreference === undefined
                    ? "unavailable"
                    : "invalid",
            );
            return;
        }
        this.sendPermissions(requestId);
    }

    private emitPermissionsRejected(
        requestId: string,
        reason: "invalid" | "unavailable",
    ): void {
        this.events.emit({ type: "permissions_rejected", requestId, reason });
    }

    private async receiveUiResponse(command: UiResponseCommand): Promise<void> {
        if (
            command.response.type === "tool_approval"
            && this.pendingApprovals.has(command.requestId)
        ) {
            const pending = this.pendingApprovals.get(command.requestId)!;
            const decision = command.response.decision;
            if (pending.allowNotes === false && command.response.notes !== undefined) {
                return;
            }
            if (
                pending.restrictedChoices === true
                && (decision === "allow_similar" || decision === "allow_always")
            ) {
                return;
            }
            if (
                (decision === "allow_similar" || decision === "allow_always")
                && (
                    (pending.permissionGrants?.length ?? 0) === 0
                    || (decision === "allow_similar"
                        ? this.options.addPermissionGrants === undefined
                        : this.options.addPermissionPreference === undefined)
                )
            ) {
                return;
            }
            if (decision === "allow_similar" || decision === "allow_always") {
                pending.standingGrantWrite = true;
            }
            if (decision === "allow_similar") {
                try {
                    await this.options.addPermissionGrants!(
                        pending.permissionGrants!,
                    );
                } catch {
                    this.finishApproval(command.requestId, {
                        behavior: "deny",
                        reason: "The session permission grants could not be saved.",
                    });
                    return;
                }
            }
            if (decision === "allow_always") {
                try {
                    for (const proposal of pending.permissionGrants!) {
                        await this.options.addPermissionPreference!(
                            proposal.when,
                        );
                    }
                } catch {
                    this.finishApproval(command.requestId, {
                        behavior: "deny",
                        reason:
                            "The permission preference could not be saved.",
                    });
                    return;
                }
            }
            pending.standingGrantWrite = true;
            this.events.emit({
                type: "ui_response",
                requestId: command.requestId,
                response: command.response,
            });
            this.finishApproval(
                command.requestId,
                approvalResult(command.response),
            );
            if (decision === "allow_always") {
                this.sendPermissions(command.requestId);
            }
            return;
        }
        if (command.response.type === "user_question") {
            this.receiveQuestionResponse(command.requestId, command.response);
            return;
        }
        if (command.response.type === "configuration_required") {
            this.receiveConfigurationRequiredResponse(
                command.requestId,
                command.response,
            );
        }
    }

    private pauseActiveTurnClock(): TurnWorkClock | undefined {
        const clock = this.activeTurnClock;
        clock?.pause();
        return clock;
    }

    private finishApproval(
        requestId: string,
        result: ToolApprovalResult,
    ): void {
        const pending = this.pendingApprovals.get(requestId);
        if (pending === undefined) {
            return;
        }
        this.pendingApprovals.delete(requestId);
        this.completeApproval(requestId, pending, result);
    }

    private completeApproval(requestId: string, pending: PendingApproval, result: ToolApprovalResult): void {
        pending.turnClock?.resume();
        clearTimeout(pending.timer);
        if (pending.signal !== undefined && pending.onAbort !== undefined) {
            pending.signal.removeEventListener("abort", pending.onAbort);
        }
        this.events.emit({
            type: "ui_request_closed",
            requestId,
            ...(result.behavior === "deny" && result.cause !== undefined ? { cause: result.cause } : {}),
        });
        pending.resolve(result);
    }

    private receiveQuestionResponse(
        requestId: string,
        response: UserQuestionUiResponse,
    ): void {
        const pending = this.pendingQuestions.get(requestId);
        if (pending === undefined) {
            return;
        }
        const result = questionResult(pending.request, response);
        if (result === undefined) {
            return;
        }
        this.events.emit({
            type: "ui_response",
            requestId,
            response,
        });
        this.finishQuestion(requestId, result);
    }

    private finishQuestion(
        requestId: string,
        result: UserQuestionResult,
    ): void {
        const pending = this.pendingQuestions.get(requestId);
        if (pending === undefined) {
            return;
        }
        this.pendingQuestions.delete(requestId);
        pending.turnClock?.resume();
        if (pending.signal !== undefined && pending.onAbort !== undefined) {
            pending.signal.removeEventListener("abort", pending.onAbort);
        }
        this.events.emit({ type: "ui_request_closed", requestId });
        pending.resolve(result);
    }

    private receiveConfigurationRequiredResponse(
        requestId: string,
        response: ConfigurationRequiredUiResponse,
    ): void {
        if (!this.pendingConfigurations.has(requestId)) return;
        this.events.emit({ type: "ui_response", requestId, response });
        this.finishConfigurationRequired(requestId, response.outcome);
    }

    private finishConfigurationRequired(
        requestId: string,
        result: ConfigurationRequiredResult,
    ): void {
        const pending = this.pendingConfigurations.get(requestId);
        if (pending === undefined) return;
        this.pendingConfigurations.delete(requestId);
        pending.turnClock?.resume();
        if (pending.signal !== undefined && pending.onAbort !== undefined) {
            pending.signal.removeEventListener("abort", pending.onAbort);
        }
        this.events.emit({ type: "ui_request_closed", requestId });
        pending.resolve(result);
    }
}

function copyModelSettings(settings: ModelTurnSettings): ModelTurnSettings {
    return {
        ...(settings.provider === undefined ? {} : { provider: settings.provider }),
        model: settings.model,
        ...(settings.reasoningEffort === undefined
            ? {}
            : { reasoningEffort: settings.reasoningEffort }),
        ...(settings.requestedReasoningEffort === undefined
            ? {}
            : { requestedReasoningEffort: settings.requestedReasoningEffort }),
        ...(settings.contextWindow === undefined
            ? {}
            : { contextWindow: settings.contextWindow }),
        ...(settings.modelContextWindow === undefined
            ? {}
            : { modelContextWindow: settings.modelContextWindow }),
        ...(settings.contextLimit === undefined
            ? {}
            : { contextLimit: settings.contextLimit }),
        ...(settings.subagentDefault === undefined
            ? {}
            : { subagentDefault: { ...settings.subagentDefault } }),
        ...(settings.reviewerDefault === undefined ? {} : {
            reviewerDefault: {
                mode: settings.reviewerDefault.mode,
                ...(settings.reviewerDefault.primary === undefined
                    ? {}
                    : { primary: { ...settings.reviewerDefault.primary } }),
                ...(settings.reviewerDefault.fallback === undefined
                    ? {}
                    : { fallback: { ...settings.reviewerDefault.fallback } }),
            },
        }),
        ...(settings.availableReasoningEfforts === undefined
            ? {}
            : {
                availableReasoningEfforts: [
                    ...settings.availableReasoningEfforts,
                ],
            }),
        ...(settings.availableModels === undefined
            ? {}
            : {
                availableModels: settings.availableModels.map((model) => ({
                    ...model,
                    levels: model.levels.map((level) => ({ ...level })),
                })),
            }),
        ...(settings.refreshableProviders === undefined
            ? {}
            : { refreshableProviders: [...settings.refreshableProviders] }),
        ...(settings.pooled === undefined
            ? {}
            : {
                pooled: settings.pooled.map((model) => ({
                    ...model,
                    levels: model.levels.map((level) => ({ ...level })),
                })),
            }),
        ...(settings.overrides === undefined ? {} : {
            overrides: {
                rows: settings.overrides.rows.map((row) => ({ ...row })),
            },
        }),
    };
}

function approvalResult(
    response: ToolApprovalUiResponse,
): ToolApprovalResult {
    return response.decision === "allow_once"
        || response.decision === "allow_similar"
        || response.decision === "allow_always"
        ? { behavior: "allow" }
        : userDenial(response.notes);
}

function userDenial(notes: string | undefined): ToolApprovalDenied {
    const said = notes === undefined ? undefined : normalizeApprovalNotes(notes);
    return {
        behavior: "deny",
        reason: "Tool use was denied by the user.",
        ...(said === undefined ? {} : { notes: said }),
    };
}

function copyPermissionGrantProposal(
    proposal: PermissionGrantProposal,
): PermissionGrantProposal {
    return {
        kind: proposal.kind,
        when: { ...proposal.when },
        scope: proposal.scope,
        lifetime: proposal.lifetime,
    };
}

function sameTurnModel(
    left: ModelTurnSettings | undefined,
    right: ModelTurnSettings | undefined,
): boolean {
    return left?.provider === right?.provider
        && left?.model === right?.model
        && left?.reasoningEffort === right?.reasoningEffort
        && left?.requestedReasoningEffort === right?.requestedReasoningEffort;
}

export function samePromptQueueState(
    left: PromptQueueState,
    right: PromptQueueState,
): boolean {
    return left.draining === right.draining
        && left.prompts.length === right.prompts.length
        && left.prompts.every((prompt, index) => {
            const other = right.prompts[index];
            return other !== undefined
                && prompt.content === other.content
                && prompt.state === other.state
                && (prompt.attachmentIds?.length ?? 0)
                    === (other.attachmentIds?.length ?? 0)
                && (prompt.attachmentIds ?? []).every(
                    (id, attachmentIndex) =>
                        id === other.attachmentIds?.[attachmentIndex],
                )
                && prompt.forwarded?.content === other.forwarded?.content
                && prompt.forwarded?.from === other.forwarded?.from
                && (prompt.forwarded?.attachmentIds?.length ?? 0)
                    === (other.forwarded?.attachmentIds?.length ?? 0)
                && (prompt.forwarded?.attachmentIds ?? []).every(
                    (id, attachmentIndex) =>
                        id === other.forwarded?.attachmentIds?.[attachmentIndex],
                )
                && prompt.sourceAgentId === other.sourceAgentId;
        });
}

// A marker labels the prompt's own text, so a prompt with no text has none.
function acceptedPrompt({ byProgram: _byProgram, ...prompt }: PromptCommand): PromptCommand {
    if (prompt.content.length > 0 || prompt.sourceAgentId === undefined) return prompt;
    const { sourceAgentId: _sourceAgentId, ...rest } = prompt;
    return rest;
}

function questionResult(
    request: UserQuestionUiRequest,
    response: UserQuestionUiResponse,
): UserQuestionResult | undefined {
    if (response.outcome === "cancelled") {
        return { outcome: "cancelled" };
    }
    if (response.outcome === "custom") {
        if (request.allowCustom === false) return undefined;
        const text = response.text.trim();
        return text.length === 0 ? undefined : { outcome: "custom", text };
    }
    const choice = request.choices.find(
        (candidate) => candidate.id === response.choiceId,
    );
    if (choice === undefined) {
        return undefined;
    }
    const notes = response.notes?.trim();
    return {
        outcome: "selected",
        choice: { ...choice },
        ...(notes === undefined || notes.length === 0 ? {} : { notes }),
    };
}

function abortedDenial(): ToolApprovalDenied {
    return { behavior: "deny", reason: "Tool approval was cancelled.", cause: "cancelled" };
}

function noClientDenial(): ToolApprovalDenied {
    return {
        behavior: "deny",
        reason: "No client is available to approve this tool.",
        cause: "no_client",
    };
}
