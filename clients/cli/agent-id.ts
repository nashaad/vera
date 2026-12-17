import type { RegisteredAgentSummary } from "../../src/host/agent-registry.ts";
import { listedTitleOf } from "../../src/host/agent-registry/session-title.ts";

export interface ResolvedAgentId {
    readonly status: "resolved";
    readonly id: string;
    readonly label: string;
}

export interface AmbiguousAgentId {
    readonly status: "ambiguous";
    readonly candidates: readonly string[];
}

export type AgentIdResolution = ResolvedAgentId | AmbiguousAgentId;

// Steps run in order; an ambiguous step stops the search, so a title is never
// consulted when an id or handle already named more than one agent.
export function resolveAgentIdentifier(
    input: string,
    agents: readonly RegisteredAgentSummary[],
): AgentIdResolution {
    // An empty input would prefix-match every id.
    if (input === "") {
        return { status: "resolved", id: input, label: input };
    }
    const exactId = agents.find((agent) => agent.id === input);
    if (exactId !== undefined) {
        return resolved(exactId);
    }
    return (
        pick(agents.filter((agent) => agent.name === input), handleCandidate)
        ?? pick(agents.filter((agent) => agent.id.startsWith(input)), handleCandidate)
        ?? pick(agents.filter((agent) => agent.title === listedTitleOf(input)), titleCandidate)
        ?? { status: "resolved", id: input, label: input }
    );
}

function pick(
    matches: readonly RegisteredAgentSummary[],
    candidate: (agent: RegisteredAgentSummary) => string,
): AgentIdResolution | undefined {
    const only = matches[0];
    if (matches.length === 1 && only !== undefined) {
        return resolved(only);
    }
    if (matches.length > 1) {
        return { status: "ambiguous", candidates: matches.map(candidate) };
    }
    return undefined;
}

function resolved(agent: RegisteredAgentSummary): ResolvedAgentId {
    return { status: "resolved", id: agent.id, label: agent.name ?? agent.id };
}

function handleCandidate(agent: RegisteredAgentSummary): string {
    return agent.name === undefined ? agent.id : `${agent.name} (${agent.id})`;
}

function titleCandidate(agent: RegisteredAgentSummary): string {
    return `${agent.title} (${agent.id})`;
}
