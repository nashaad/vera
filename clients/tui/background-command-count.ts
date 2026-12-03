import type {
    ListAgentsOptions,
    ListedAgentsPage,
} from "../../src/host/agent-list-client.ts";
import { HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT } from "../../src/host/capabilities.ts";
import type { TuiAgentClient } from "./agent-client.ts";

export const BACKGROUND_COMMAND_PAGE_SIZE = 50;
export const QUIT_COUNT_TIMEOUT_MS = 2_000;
const BACKGROUND_COMMAND_MAX_PAGES = 100;

export type ListSessionPage = (
    options: ListAgentsOptions,
) => Promise<ListedAgentsPage>;

export async function currentBackgroundCommandCount(
    listSessionPage: ListSessionPage | undefined,
    agentId: string | undefined,
): Promise<number> {
    if (listSessionPage === undefined) {
        throw new Error("Session listing is unavailable");
    }
    if (agentId === undefined) {
        throw new Error("Current conversation ID is unavailable");
    }

    let cursor: string | undefined;
    for (let pageIndex = 0; pageIndex < BACKGROUND_COMMAND_MAX_PAGES; pageIndex++) {
        const page = await listSessionPage({
            limit: BACKGROUND_COMMAND_PAGE_SIZE,
            order: "recent",
            ...(cursor === undefined ? {} : { cursor }),
        });
        if ((page.unavailableWorkers?.length ?? 0) > 0) {
            throw new Error("A pool worker is unavailable, so the conversation count cannot be verified");
        }
        const agent = page.agents.find((candidate) => candidate.id === agentId);
        if (agent !== undefined) return agent.background_commands ?? 0;
        if (page.nextCursor === undefined || page.nextCursor === cursor) {
            throw new Error("Current conversation is missing from the host session list");
        }
        cursor = page.nextCursor;
    }

    throw new Error("Current conversation was not found within 5,000 sessions");
}

export function shouldConfirmQuit(backgroundCommandCount: number): boolean {
    return backgroundCommandCount > 0;
}

export interface QuitBackgroundCommandSummary {
    readonly total: number;
    readonly current: number;
    readonly other: number;
    readonly conversations: number;
    readonly message: string;
    /** True when a lookup failed, so `total` may undercount. */
    readonly unknown: boolean;
}

interface QuitCount {
    readonly count: number;
    readonly unknown: boolean;
}

const KNOWN_ZERO: QuitCount = { count: 0, unknown: false };

// The attachment answers for any conversation the client is attached to, listed or not.
function quitCount(
    listSessionPage: ListSessionPage | undefined,
    client: TuiAgentClient,
    agentId: string,
): Promise<QuitCount> {
    const read = client.readBackgroundCommandCount !== undefined
        && client.supportsHostCapability?.(HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT) === true
        ? client.readBackgroundCommandCount(AbortSignal.timeout(QUIT_COUNT_TIMEOUT_MS))
        : currentBackgroundCommandCount(listSessionPage, agentId);
    return read.then(
        (count) => ({ count, unknown: false }),
        () => ({ count: 0, unknown: true }),
    );
}

export async function quitBackgroundCommandSummary(
    listSessionPage: ListSessionPage | undefined,
    currentClient: TuiAgentClient | undefined,
    otherClient: TuiAgentClient | undefined,
    additionalClients: readonly TuiAgentClient[] = [],
): Promise<QuitBackgroundCommandSummary> {
    const currentAgentId = currentClient?.agentId;
    const seen = new Set<string>();
    if (currentAgentId !== undefined) seen.add(currentAgentId);
    const others: Array<{ client: TuiAgentClient; agentId: string }> = [];
    for (const client of [otherClient, ...additionalClients]) {
        const agentId = client?.agentId;
        if (client === undefined || agentId === undefined || seen.has(agentId)) continue;
        seen.add(agentId);
        others.push({ client, agentId });
    }
    const [currentResult, ...otherResults] = await Promise.all([
        currentClient === undefined || currentAgentId === undefined
            ? KNOWN_ZERO
            : quitCount(listSessionPage, currentClient, currentAgentId),
        ...others.map(({ client, agentId }) => quitCount(listSessionPage, client, agentId)),
    ]);
    const current = currentResult!.count;
    const other = otherResults.reduce((total, result) => total + result.count, 0);
    const total = current + other;
    const conversations = Number(current > 0) + otherResults.filter((result) => result.count > 0).length;
    const command = total === 1 ? "1 background command" : `${total} background commands`;
    const message = conversations > 1
        ? `${command} are running in ${conversations} conversations.`
        : current > 0
        ? `${command} ${total === 1 ? "is" : "are"} running in this conversation.`
        : `${command} ${total === 1 ? "is" : "are"} running in another conversation.`;
    return {
        total,
        current,
        other,
        conversations,
        message,
        unknown: currentResult!.unknown || otherResults.some((result) => result.unknown),
    };
}

export function stopAndCloseDescription(count: number): string {
    if (count <= 0) return "stop this conversation and its running turn";
    const commands = count === 1 ? "1 background command" : `${count} background commands`;
    return `stop this conversation and its ${commands}`;
}

export function stopAndSwitchDescription(count: number): string {
    const commands = count === 1 ? "1 background command" : `${count} background commands`;
    return `stop this conversation and its ${commands}, then open the one you picked`;
}

export function stopAndCreateDescription(count: number): string {
    const commands = count === 1 ? "1 background command" : `${count} background commands`;
    return `stop it and its ${commands}, then start a new one`;
}
