import { join } from "node:path";

import { loadPoolFile } from "../../model/pool-file-loader.ts";
import { resolveBoundModelRef } from "../../model/pool-names.ts";
import { UserFacingError } from "../../user-facing-error.ts";
import type { AgentRegistry } from "../agent-registry.ts";

export interface CreateModelRequest {
    readonly model?: string;
    readonly effort?: string;
}

// Applied after the agent is selected, so an explicit model or effort wins over the agent's default pair.
export async function applyCreateModelRequest(
    registry: AgentRegistry,
    id: string,
    request: CreateModelRequest,
): Promise<void> {
    const entry = registry.agents.get(id);
    if (entry === undefined) return;
    const patch: { provider?: string; model?: string; reasoningEffort?: string } = {};
    if (request.model !== undefined) {
        const home = registry.options.home;
        const pool = loadPoolFile({
            repoRoot: entry.store.header.cwd,
            ...(home === undefined ? {} : { userPath: join(home, "pool.json") }),
        }).merged;
        const bound = resolveBoundModelRef(pool, request.model);
        if (bound === undefined) {
            throw new UserFacingError(`${request.model} is not in your model library.`);
        }
        patch.provider = bound.provider;
        patch.model = bound.model;
    }
    if (request.effort !== undefined) patch.reasoningEffort = request.effort;
    const applied = await registry.updateSessionModelSettings(id, patch);
    if (request.effort !== undefined) {
        if (applied?.settings.reasoningEffort === request.effort) return;
        throw new UserFacingError(`Effort "${request.effort}" is not available for ${request.model ?? "the default model"}.`);
    }
    if (applied !== undefined) return;
    throw new UserFacingError(`${request.model} cannot be selected for this session.`);
}
