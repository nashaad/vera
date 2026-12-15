import { findCatalogAgent, loadAgentCatalog, type AgentCatalog } from "../../agents/catalog.ts";
import { accessModeUnderAgent } from "../../agents/access.ts";
import { DEFAULT_AGENT, type AgentDefinition } from "../../agents/definition.ts";
import { agentSnapshotDrift, resolveAgentSnapshot, type AgentSnapshot } from "../../agents/snapshot.ts";
import { writeAgentDefaultPair } from "../../agents/writer.ts";
import { EngineEventBus, type EngineEvent } from "../../engine/events.ts";
import type { AgentCatalogUpdate } from "../../engine/protocol.ts";
import type { PluginCatalog } from "../../plugins/catalog.ts";
import type { ModelTurnSettings } from "../../engine/model-settings.ts";
import { PermissionModeSyncError } from "../../engine/inbound-command-router.ts";
import { BUILT_IN_PERMISSION_MODE_NAMES, builtInPermissionMode, isApprovalMode, type ApprovalMode } from "../../engine/permissions.ts";
import { narrowAgainstParent } from "../../engine/subagent.ts";
import { decideSkillInvocation, loadSkillCommandCatalog, type SkillCommandCatalog, type SkillInvocationDecision } from "../../skills/commands.ts";
import { sessionIsSubagent } from "../../store/session-store.ts";
import { delegationAllows } from "./helpers.ts";
import { RESUME_SELECT_REQUEST_ID, samePair, type RegisteredAgentEntry } from "./support.ts";
import type { AgentRegistry } from "../agent-registry.ts";

function syncWorkerAfterPermissionChange(
    reg: AgentRegistry,
    id: string,
    mode: ApprovalMode | undefined,
): ApprovalMode | undefined {
    try {
        reg.pushWorkerState(id);
    } catch (error) {
        if (mode !== undefined) {
            throw new PermissionModeSyncError(mode, error);
        }
        throw error;
    }
    return mode;
}

export async function updateSessionPermissionMode(reg: AgentRegistry, id: string, mode: ApprovalMode): Promise<ApprovalMode | undefined> {
        const result = await reg.applySessionPermissionMode(id, mode);
        return syncWorkerAfterPermissionChange(reg, id, result);
    }

export async function applySessionPermissionMode(reg: AgentRegistry, id: string, mode: ApprovalMode): Promise<ApprovalMode | undefined> {
        const entry = reg.agents.get(id);
        if (
            entry === undefined
            || entry.agent.closed
            || entry.agent.failed
            || !isApprovalMode(mode)
            || (
                builtInPermissionMode(mode) === undefined
                && reg.options.permissionModes?.[mode] === undefined
            )
        ) {
            return undefined;
        }
        await reg.leaveAgentThatForbidsAccess(entry, id, mode);
        await entry.store.appendApprovalMode(
            mode,
            mode === reg.selectedAgentPosture(entry) ? "agent-default" : "user",
        );
        entry.approvalMode = mode;
        return entry.approvalMode;
    }

export async function leaveAgentThatForbidsAccess(reg: AgentRegistry, entry: RegisteredAgentEntry, id: string, mode: ApprovalMode): Promise<void> {
        const active = entry.selectedAgent;
        if (active?.forbiddenAccess?.includes(mode) !== true) return;
        const switched = await reg.selectAgentFor(id, DEFAULT_AGENT.name);
        if (switched === undefined) return;
        entry.events.emit({
            type: "agent_selected",
            update: {
                requestId: `permissions-${mode}`,
                ...switched,
                notice:
                    `Switched to default because ${active.name} does not allow ${mode.replaceAll("_", " ")} access.`,
            },
        });
    }

export function selectedAgentDefaultPair(reg: AgentRegistry, entry: RegisteredAgentEntry): ModelTurnSettings | undefined {
        return pooledDefaultPair(reg, entry.store.header.cwd, entry.selectedAgent?.defaultPair);
    }

export function pooledDefaultPair(reg: AgentRegistry, cwd: string, pair: AgentDefinition["defaultPair"]): ModelTurnSettings | undefined {
        if (pair === undefined) return undefined;
        const pooled = reg.options.readPool?.(cwd) ?? [];
        const pooledEntry = pooled.find((candidate) =>
            candidate.poolName === pair.name
        );
        return pooledEntry === undefined ? undefined : {
            provider: pooledEntry.provider,
            model: pooledEntry.model,
            ...(pair.effort === undefined ? {} : { reasoningEffort: pair.effort }),
        } as ModelTurnSettings;
    }

export function selectedAgentPosture(reg: AgentRegistry, entry: RegisteredAgentEntry): ApprovalMode | undefined {
        const named = entry.selectedAgent?.posture;
        return named !== undefined && isApprovalMode(named)
            ? named
            : reg.defaultApprovalMode;
    }

export type ListedAgent = AgentCatalogUpdate["agents"][number];

export interface AgentListing {
    readonly selected: string;
    readonly agents: readonly ListedAgent[];
    readonly notices: readonly string[];
}

export interface NewSessionAgents {
    readonly startsOn: string;
    readonly agents: readonly ListedAgent[];
    readonly notices: readonly string[];
}

// The wire shape of a catalog, minus hidden agents; the per-session and new-session lists both use it.
export function listedAgents(catalog: AgentCatalog): readonly ListedAgent[] {
    return catalog.agents.filter((agent) => agent.definition.hidden !== true).map((agent) => ({
        name: agent.definition.name,
        ...(agent.definition.description === undefined
            ? {}
            : { description: agent.definition.description }),
        scope: agent.scope,
        writable: agent.writable,
        ...(agent.plugin === undefined ? {} : { plugin: agent.plugin }),
        ...(agent.definition.tools === undefined
            ? {}
            : { tools: agent.definition.tools }),
        ...(agent.definition.skills === undefined
            ? {}
            : { skills: agent.definition.skills }),
        ...(agent.definition.posture === undefined
            ? {}
            : { posture: agent.definition.posture }),
        ...(agent.definition.forbiddenAccess === undefined
            ? {}
            : { forbiddenAccess: agent.definition.forbiddenAccess }),
        ...(agent.definition.subagentAssignment === undefined ? {} : {
            subagentAssignment: agent.definition.subagentAssignment,
        }),
        ...(agent.definition.defaultPair === undefined
            ? {}
            : { defaultPair: agent.definition.defaultPair }),
    }));
}

export async function listAgentsFor(reg: AgentRegistry, id: string): Promise<AgentListing> {
        const entry = reg.agents.get(id);
        if (entry === undefined) {
            return { selected: DEFAULT_AGENT.name, agents: [], notices: [] };
        }
        const catalog = await reg.agentCatalogFor(entry);
        return {
            selected: entry.selectedAgent?.name ?? DEFAULT_AGENT.name,
            agents: listedAgents(catalog),
            notices: catalog.notices,
        };
    }

// A new session, folder or chat, starts on the default agent. A chat has no repo folder to read.
export async function listNewSessionAgents(reg: AgentRegistry, workspace: string | undefined): Promise<NewSessionAgents> {
        return newSessionAgentsOf(await loadAgentCatalogFor(reg, workspace));
    }

export function newSessionAgentsOf(catalog: AgentCatalog): NewSessionAgents {
        return {
            startsOn: DEFAULT_AGENT.name,
            agents: listedAgents(catalog),
            notices: catalog.notices,
        };
    }

export async function listSkillsFor(reg: AgentRegistry, id: string): Promise<SkillCommandCatalog> {
        const entry = reg.agents.get(id);
        if (entry === undefined || entry.agent.closed || entry.agent.failed) {
            return { skills: [], warnings: ["Skill commands are unavailable."] };
        }
        return loadSkillCommandCatalog({
            repoRoot: entry.store.header.cwd,
            ...(entry.selectedAgent?.skills === undefined
                ? {}
                : { allowedSkills: entry.selectedAgent.skills }),
        });
    }

export async function decideSkillInvocationFor(reg: AgentRegistry, id: string, name: string): Promise<SkillInvocationDecision> {
        const entry = reg.agents.get(id);
        if (entry === undefined || entry.agent.closed || entry.agent.failed) {
            return { allowed: false, reason: `/${name} is unavailable.` };
        }
        return decideSkillInvocation({
            repoRoot: entry.store.header.cwd,
            name,
            ...(entry.selectedAgent?.skills === undefined
                ? {}
                : { allowedSkills: entry.selectedAgent.skills }),
            isSubagent: sessionIsSubagent(entry.store.header),
        });
    }

export async function agentCatalogFor(
    reg: AgentRegistry,
    entry: RegisteredAgentEntry,
    pluginCatalog?: PluginCatalog,
): Promise<AgentCatalog> {
        return loadAgentCatalogFor(reg, entry.store.header.cwd, pluginCatalog);
    }

export async function loadAgentCatalogFor(
    reg: AgentRegistry,
    repoRoot: string | undefined,
    pluginCatalog?: PluginCatalog,
): Promise<AgentCatalog> {
        return loadAgentCatalog({
            ...(repoRoot === undefined ? {} : { repoRoot }),
            ...(pluginCatalog === undefined ? {} : { pluginCatalog }),
            permissionModes: [
                ...BUILT_IN_PERMISSION_MODE_NAMES,
                ...Object.keys(reg.options.permissionModes ?? {}),
            ],
            interactive: true,
            ...(reg.options.registeredAgents === undefined
                ? {}
                : { registered: reg.options.registeredAgents }),
        });
    }

export async function selectAgentFor(reg: AgentRegistry, id: string, name: string): Promise<{
        readonly name: string;
        readonly tools?: readonly string[];
        readonly skills?: readonly string[];
        readonly posture?: string;
        readonly forbiddenAccess?: readonly string[];
        readonly notice?: string;
        readonly permissionChanged?: boolean;
    } | undefined> {
        try {
            return await reg.applySelectedAgent(id, name);
        } finally {
            // A refused selection can still have saved a narrower mode, which the worker must follow.
            pushWorkerStateQuietly(reg, id);
        }
    }

export async function applySelectedAgent(reg: AgentRegistry, id: string, name: string, options: { readonly allowHidden?: boolean } = {}): Promise<{
        readonly name: string;
        readonly tools?: readonly string[];
        readonly skills?: readonly string[];
        readonly posture?: string;
        readonly forbiddenAccess?: readonly string[];
        readonly notice?: string;
        readonly permissionChanged?: boolean;
    } | undefined> {
        const entry = reg.agents.get(id);
        if (entry === undefined || entry.agent.closed || entry.agent.failed) {
            return undefined;
        }
        const catalog = await reg.agentCatalogFor(entry);
        const found = findCatalogAgent(catalog, name);
        if (found === undefined) return undefined;
        // A hidden agent answers like an unknown name, except the one named for the session's own project role.
        if (
            found.definition.hidden === true
            && options.allowHidden !== true
            && entry.projectRole !== found.definition.name
        ) return undefined;
        const snapshot = resolveAgentSnapshot(found.definition);
        const mode = accessModeUnderAgent(snapshot, entry.approvalMode, [
            ...BUILT_IN_PERMISSION_MODE_NAMES,
            ...Object.keys(reg.options.permissionModes ?? {}),
        ]);
        if (
            mode === undefined
            || (mode !== entry.approvalMode && !isApprovalMode(mode))
        ) {
            throw new Error(
                `Agent ${snapshot.name} forbids permission mode ${entry.approvalMode} and has no narrower mode to run in, so it was not selected.`,
            );
        }
        // The mode is written first so a failed write never leaves a restricted
        // agent selected under a wider mode.
        const permissionChanged = mode !== entry.approvalMode;
        if (permissionChanged) {
            await entry.store.appendApprovalMode(mode, "agent-default");
            // The store holds the narrower mode now, so memory follows even if the agent write fails.
            entry.approvalMode = mode;
        }
        await entry.store.appendSelectedAgent(snapshot.name, snapshot);
        entry.selectedAgent = snapshot;
        const notice = await adoptDefaultPairOrExplain(reg, entry, found.definition);
        return {
            name: snapshot.name,
            ...(snapshot.tools === undefined ? {} : { tools: snapshot.tools }),
            ...(snapshot.skills === undefined
                ? {}
                : { skills: snapshot.skills }),
            ...(snapshot.posture === undefined
                ? {}
                : { posture: snapshot.posture }),
            ...(snapshot.forbiddenAccess === undefined
                ? {}
                : { forbiddenAccess: snapshot.forbiddenAccess }),
            ...(permissionChanged ? { permissionChanged: true } : {}),
            ...(notice === undefined ? {} : { notice }),
        };
    }

// A push failure must not replace the selection's own result or error.
function pushWorkerStateQuietly(reg: AgentRegistry, id: string): void {
    try {
        const pending: unknown = reg.pushWorkerState(id);
        if (pending instanceof Promise) {
            pending.catch(() => {});
        }
    } catch {
    }
}

// The agent is saved by now, so a model-pair write that fails is a notice, not a refusal.
async function adoptDefaultPairOrExplain(reg: AgentRegistry, entry: RegisteredAgentEntry, definition: AgentDefinition): Promise<string | undefined> {
    try {
        return await reg.adoptAgentDefaultPair(entry, definition);
    } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        return `${definition.name} was selected, but its default model could not be saved (${reason}). The session kept its previous model.`;
    }
}

export async function adoptAgentDefaultPair(reg: AgentRegistry, entry: RegisteredAgentEntry, definition: AgentDefinition): Promise<string | undefined> {
        const origin = entry.store.modelSettingsOrigin();
        if (origin === "user") return undefined;
        const unresolvable = definition.defaultPair !== undefined
            && reg.selectedAgentDefaultPair(entry) === undefined;
        const target = reg.effectiveDefaultPair(entry);
        if (
            entry.store.header.delegation !== undefined
            && !delegationAllows(entry.store.header.delegation, target)
        ) {
            return `${definition.name}'s default model is outside this delegated session's persisted boundary.`;
        }
        if (!samePair(target, entry.modelSettings)) {
            await entry.store.appendModelSettings(target, "agent-default");
            entry.modelSettings = target;
            entry.requestedReasoningEffort = undefined;
            reg.announceSessionUpdated(entry);
        }
        return unresolvable
            ? `${definition.name} names the pair ${definition.defaultPair!.name}, which is not in your pool. The session kept the host default.`
            : undefined;
    }

export async function reconcileResumedSelectedAgent(reg: AgentRegistry, entry: RegisteredAgentEntry, events: EngineEventBus): Promise<void> {
        const recorded = entry.selectedAgent;
        if (recorded === undefined) return;
        // start() awaits this, and the loop subscribes to the bus only after that.
        const announce = (event: EngineEvent): void => {
            setTimeout(() => events.emit(event), 0);
        };
        try {
            const catalog = await reg.agentCatalogFor(entry);
            const found = findCatalogAgent(catalog, recorded.name);
            if (found === undefined) {
                entry.selectedAgent = undefined;
                announce({
                    type: "agent_selected",
                    update: {
                        requestId: RESUME_SELECT_REQUEST_ID,
                        name: DEFAULT_AGENT.name,
                        notice:
                            `The agent ${recorded.name} is gone, so this session switched to default.`,
                    },
                });
                return;
            }
            const resolved = resolveAgentSnapshot(found.definition);
            // A delegated child's record holds the parent's limits; the definition alone does not.
            const current = entry.store.header.delegation === undefined
                ? resolved
                : narrowAgainstParent(resolved, recorded);
            const access = await narrowResumedAccess(reg, entry, current);
            if (access.kind === "no_allowed_mode") {
                entry.selectedAgent = undefined;
                announce({
                    type: "agent_selected",
                    update: {
                        requestId: RESUME_SELECT_REQUEST_ID,
                        name: DEFAULT_AGENT.name,
                        notice:
                            `Switched to default because ${current.name} does not allow ${entry.approvalMode.replaceAll("_", " ")} access.`,
                    },
                });
                return;
            }
            entry.selectedAgent = current;
            const narrowed = access.kind === "narrowed" ? access.mode : undefined;
            const drift = agentSnapshotDrift(recorded, current);
            if (drift.length > 0) {
                announce({
                    type: "agent_selected",
                    update: {
                        requestId: RESUME_SELECT_REQUEST_ID,
                        name: current.name,
                        ...(current.tools === undefined
                            ? {}
                            : { tools: current.tools }),
                        ...(current.skills === undefined
                            ? {}
                            : { skills: current.skills }),
                        ...(current.posture === undefined
                            ? {}
                            : { posture: current.posture }),
                        ...(current.forbiddenAccess === undefined
                            ? {}
                            : { forbiddenAccess: current.forbiddenAccess }),
                        notice: `${recorded.name} changed since it was selected: ${
                            drift.join(", ")
                        }.${
                            narrowed === undefined
                                ? ""
                                : ` Access is now ${narrowed.replaceAll("_", " ")}.`
                        }`,
                    },
                });
            }
        } catch {
        }
    }

type ResumedAccess =
    | { readonly kind: "unchanged" }
    | { readonly kind: "narrowed"; readonly mode: ApprovalMode }
    | { readonly kind: "no_allowed_mode" };

// Only forbidden_access is enforced on resume: a posture applies when the definition is
// selected, and the user may have widened past it since. The narrowing holds in
// memory even if the record fails to write, and the next resume repeats it.
async function narrowResumedAccess(
    reg: AgentRegistry,
    entry: RegisteredAgentEntry,
    current: AgentSnapshot,
): Promise<ResumedAccess> {
    if (current.forbiddenAccess?.includes(entry.approvalMode) !== true) {
        return { kind: "unchanged" };
    }
    const mode = accessModeUnderAgent(current, entry.approvalMode, [
        ...BUILT_IN_PERMISSION_MODE_NAMES,
        ...Object.keys(reg.options.permissionModes ?? {}),
    ]);
    if (mode === undefined || !isApprovalMode(mode)) {
        return { kind: "no_allowed_mode" };
    }
    entry.approvalMode = mode;
    try {
        await entry.store.appendApprovalMode(mode, "agent-default");
    } catch {
    }
    return { kind: "narrowed", mode };
}

export async function updateAgentDefaultPairFor(reg: AgentRegistry, id: string, name: string, pair: { readonly name: string; readonly effort?: string } | null): Promise<string | undefined> {
        const entry = reg.agents.get(id);
        if (entry === undefined) return "No such session";
        const catalog = await reg.agentCatalogFor(entry);
        const found = findCatalogAgent(catalog, name);
        if (found === undefined) return `No agent named ${name}`;
        if (!found.writable || found.path === undefined) {
            if (found.scope === "system") return `${name} is built in, so its file cannot be written`;
            return found.scope === "plugin"
                ? `${name} is provided by a plugin, so its file cannot be written`
                : `${name} is registered by an extension, so its file cannot be written`;
        }
        try {
            await writeAgentDefaultPair(found.path, pair);
        } catch (error) {
            return error instanceof Error ? error.message : String(error);
        }
        if (entry.selectedAgent?.name === name) {
            entry.selectedAgent = {
                ...entry.selectedAgent,
                ...(pair === null ? {} : { defaultPair: pair }),
            };
            if (pair === null) {
                const { defaultPair: _cleared, ...rest } = entry.selectedAgent;
                entry.selectedAgent = rest;
            }
            await entry.store.appendModelSettings(
                entry.modelSettings,
                reg.originFor(entry, entry.modelSettings),
            );
        }
        return undefined;
    }

export async function updateApprovalMode(reg: AgentRegistry, id: string, mode: ApprovalMode): Promise<ApprovalMode | undefined> {
        const result = await reg.applyApprovalMode(id, mode);
        return syncWorkerAfterPermissionChange(reg, id, result);
    }

export async function applyApprovalMode(reg: AgentRegistry, id: string, mode: ApprovalMode): Promise<ApprovalMode | undefined> {
        const entry = reg.agents.get(id);
        if (
            entry === undefined
            || entry.agent.closed
            || entry.agent.failed
            || !isApprovalMode(mode)
            || (
                builtInPermissionMode(mode) === undefined
                && reg.options.permissionModes?.[mode] === undefined
            )
        ) {
            return undefined;
        }
        await reg.leaveAgentThatForbidsAccess(entry, id, mode);
        await entry.store.appendApprovalMode(mode);
        await reg.options.updateApprovalDefault?.(mode);
        reg.defaultApprovalMode = mode;
        entry.approvalMode = mode;
        return entry.approvalMode;
    }

export function approvalModeOf(reg: AgentRegistry, agentId: string): ApprovalMode | undefined {
        return reg.agents.get(agentId)?.approvalMode;
    }
