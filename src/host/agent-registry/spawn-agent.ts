import { accessModeUnderAgent } from "../../agents/access.ts";
import { findCatalogAgent } from "../../agents/catalog.ts";
import { resolveAgentSnapshot, type AgentSnapshot } from "../../agents/snapshot.ts";
import { BUILT_IN_PERMISSION_MODE_NAMES, isApprovalMode, type ApprovalMode } from "../../engine/permissions.ts";
import { narrowAgainstParent, type SpawnModelDefault } from "../../engine/subagent.ts";
import type { ToolEffectContext } from "../../tools/types.ts";
import type { AgentRegistry } from "../agent-registry.ts";
import { loadAgentCatalogFor, pooledDefaultPair } from "./select.ts";

export type BackgroundSpawnAgent =
    | {
        readonly ok: true;
        readonly snapshot: AgentSnapshot;
        readonly approvalMode: ApprovalMode;
        readonly defaultModel?: SpawnModelDefault;
    }
    | { readonly ok: false; readonly error: string };

/** The agent a background child runs as, never wider than the parent that named it. */
export async function resolveBackgroundSpawnAgent(
    reg: AgentRegistry,
    cwd: string,
    name: string,
    context: ToolEffectContext,
): Promise<BackgroundSpawnAgent> {
    const definition = findCatalogAgent(await loadAgentCatalogFor(reg, cwd), name)?.definition;
    if (definition === undefined || definition.hidden === true) {
        return { ok: false, error: `No agent named ${name}` };
    }
    if (definition.nudges !== undefined) {
        return {
            ok: false,
            error: `Agent ${definition.name} carries nudges, which a subagent cannot show.`,
        };
    }
    const snapshot = narrowAgainstParent(resolveAgentSnapshot(definition), context.selectedAgent);
    const mode = accessModeUnderAgent(snapshot, context.approvalMode, [
        ...BUILT_IN_PERMISSION_MODE_NAMES,
        ...Object.keys(reg.options.permissionModes ?? {}),
    ]);
    if (mode === undefined || (mode !== context.approvalMode && !isApprovalMode(mode))) {
        return {
            ok: false,
            error: `Agent ${definition.name} forbids permission mode ${context.approvalMode} and has no narrower mode to run in.`,
        };
    }
    const defaultModel = pooledDefaultPair(reg, cwd, definition.defaultPair);
    return {
        ok: true,
        snapshot,
        approvalMode: mode as ApprovalMode,
        ...(defaultModel === undefined ? {} : { defaultModel }),
    };
}
