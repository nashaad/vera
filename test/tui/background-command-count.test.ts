import { expect, test } from "bun:test";
import type { RegisteredAgentSummary } from "../../src/host/agent-registry.ts";
import type { ListedAgentsPage } from "../../src/host/agent-list-client.ts";
import {
    BACKGROUND_COMMAND_PAGE_SIZE,
    currentBackgroundCommandCount,
    quitBackgroundCommandSummary,
    shouldConfirmQuit,
    stopAndCloseDescription,
    type ListSessionPage,
} from "../../clients/tui/background-command-count.ts";
import type { TuiAgentClient } from "../../clients/tui/agent-client.ts";
import { createSettingsAnsweringClient } from "../support/settings-answering-client.ts";

// A client on an older host: no count method, so the session list answers.
function listClient(agentId: string): TuiAgentClient {
    return createSettingsAnsweringClient({ agentId, model: "faux/test" });
}

function quit(
    list: ListSessionPage | undefined,
    current: string | undefined,
    other: string | undefined,
): ReturnType<typeof quitBackgroundCommandSummary> {
    return quitBackgroundCommandSummary(
        list,
        current === undefined ? undefined : listClient(current),
        other === undefined ? undefined : listClient(other),
    );
}

interface AttachmentClient {
    readonly client: TuiAgentClient;
    readonly reads: Array<AbortSignal | undefined>;
}

// A client whose attachment answers with `answer`: a number, or a rejection.
function attachmentClient(
    agentId: string | undefined,
    answer: number | Error,
): AttachmentClient {
    const reads: Array<AbortSignal | undefined> = [];
    const client = createSettingsAnsweringClient({
        agentId: agentId ?? "unused",
        model: "faux/test",
        readBackgroundCommandCount: async (signal) => {
            reads.push(signal);
            if (answer instanceof Error) throw answer;
            return answer;
        },
    });
    return { client: agentId === undefined ? { ...client, agentId: undefined } : client, reads };
}

function listedPage(
    agents: readonly { readonly id: string; readonly background_commands?: number }[],
    nextCursor?: string,
    unavailableWorkers?: readonly string[],
): ListedAgentsPage {
    return {
        agents: agents as readonly RegisteredAgentSummary[],
        ...(nextCursor === undefined ? {} : { nextCursor }),
        ...(unavailableWorkers === undefined ? {} : { unavailableWorkers }),
    };
}

test("@core close-picker copy describes the running turn or background commands", () => {
    expect(stopAndCloseDescription(0))
        .toBe("stop this conversation and its running turn");
    expect(stopAndCloseDescription(1))
        .toBe("stop this conversation and its 1 background command");
    expect(stopAndCloseDescription(2))
        .toBe("stop this conversation and its 2 background commands");
});

test("@core current background-command count pages to the active conversation", async () => {
    const requests: { limit?: number; cursor?: string; order?: string }[] = [];
    const count = await currentBackgroundCommandCount(async (options) => {
        requests.push(options);
        return requests.length === 1
            ? listedPage([{ id: "other" }], "next")
            : listedPage([{ id: "active", background_commands: 2 }]);
    }, "active");

    expect(count).toBe(2);
    expect(requests).toEqual([
        { limit: BACKGROUND_COMMAND_PAGE_SIZE, order: "recent" },
        { limit: BACKGROUND_COMMAND_PAGE_SIZE, order: "recent", cursor: "next" },
    ]);
});

test("@core quit only confirms when at least one background command is running", () => {
    expect(shouldConfirmQuit(0)).toBe(false);
    expect(shouldConfirmQuit(1)).toBe(true);
});

test("@core quit summary distinguishes current, other, and spread commands", async () => {
    const agents = [
        { id: "current", background_commands: 2 },
        { id: "other", background_commands: 2 },
    ];
    const list = async () => listedPage(agents);

    await expect(quit(list, "current", undefined))
        .resolves.toMatchObject({
            total: 2,
            current: 2,
            other: 0,
            conversations: 1,
            message: "2 background commands are running in this conversation.",
        });
    await expect(quit(list, "current", "other"))
        .resolves.toMatchObject({
            total: 4,
            current: 2,
            other: 2,
            conversations: 2,
            message: "4 background commands are running in 2 conversations.",
        });
    await expect(quit(async () => listedPage([
        { id: "current" },
        { id: "other", background_commands: 1 },
    ]), "current", "other"))
        .resolves.toMatchObject({
            total: 1,
            current: 0,
            other: 1,
            conversations: 1,
            message: "1 background command is running in another conversation.",
        });
    await expect(quit(list, "other", "other"))
        .resolves.toMatchObject({
            total: 2,
            current: 2,
            other: 0,
            conversations: 1,
            message: "2 background commands are running in this conversation.",
        });
});

test("@core quit wording uses singular for one current or other command", async () => {
    const list = async () => listedPage([
        { id: "current", background_commands: 1 },
        { id: "other", background_commands: 1 },
    ]);
    await expect(quit(list, "current", undefined))
        .resolves.toMatchObject({ message: "1 background command is running in this conversation." });
    await expect(quit(list, "current", "other"))
        .resolves.toMatchObject({ message: "2 background commands are running in 2 conversations." });
});

test("@core quit still counts the other attachment when one lookup fails", async () => {
    let requests = 0;
    const list = async () => {
        requests += 1;
        if (requests === 1) throw new Error("lookup unavailable");
        return listedPage([{ id: "other", background_commands: 2 }]);
    };
    await expect(quit(list, "current", "other"))
        .resolves.toMatchObject({
            total: 2,
            message: "2 background commands are running in another conversation.",
        });
    await expect(quit(async () => listedPage([
        { id: "other", background_commands: 1 },
    ]), undefined, "other"))
        .resolves.toMatchObject({
            total: 1,
            message: "1 background command is running in another conversation.",
        });
});

test("@core quit summary marks every unreadable count unknown, not zero", async () => {
    let pages = 0;
    const unreadable: readonly [string, ListSessionPage | undefined][] = [
        ["no lister", undefined],
        ["a pool worker is unavailable", async () => listedPage([{ id: "current" }], undefined, ["worker-7"])],
        ["the conversation is missing from the list", async () => listedPage([{ id: "elsewhere" }])],
        ["a page fails", async () => { throw new Error("host page failed"); }],
        ["the page limit is reached", async () => listedPage([], `cursor-${pages++}`)],
    ];
    for (const [reason, list] of unreadable) {
        const summary = await quit(list, "current", undefined);
        expect({ reason, total: summary.total, unknown: summary.unknown })
            .toEqual({ reason, total: 0, unknown: true });
    }
});

test("@core quit summary treats a missing id and a known zero as known", async () => {
    const list = async () => listedPage([{ id: "current" }, { id: "other" }]);
    for (const [current, other] of [
        [undefined, undefined],
        ["current", undefined],
        ["current", "current"],
        ["current", "other"],
        [undefined, "other"],
    ] as const) {
        await expect(quit(list, current, other))
            .resolves.toMatchObject({ total: 0, unknown: false });
    }
    await expect(quit(undefined, undefined, undefined))
        .resolves.toMatchObject({ total: 0, unknown: false });
});

test("@core quit summary keeps a known count and its message beside an unreadable one", async () => {
    const list = async () => listedPage([{ id: "current", background_commands: 2 }]);
    await expect(quit(list, "current", "gone"))
        .resolves.toMatchObject({
            total: 2,
            current: 2,
            other: 0,
            conversations: 1,
            unknown: true,
            message: "2 background commands are running in this conversation.",
        });
    await expect(quit(
        async () => listedPage([{ id: "other", background_commands: 1 }]),
        "gone",
        "other",
    )).resolves.toMatchObject({
        total: 1,
        unknown: true,
        message: "1 background command is running in another conversation.",
    });
    await expect(quit(list, "current", undefined))
        .resolves.toMatchObject({ total: 2, unknown: false });
});

test("@core quit reads each pane's count over its own attachment and leaves the list alone", async () => {
    let listed = 0;
    const list: ListSessionPage = async () => {
        listed += 1;
        return listedPage([]);
    };
    const current = attachmentClient("current", 2);
    const other = attachmentClient("sidekick", 1);
    await expect(quitBackgroundCommandSummary(list, current.client, other.client))
        .resolves.toMatchObject({
            total: 3,
            current: 2,
            other: 1,
            conversations: 2,
            unknown: false,
            message: "3 background commands are running in 2 conversations.",
        });
    expect(listed).toBe(0);
    expect(current.reads).toHaveLength(1);
    expect(other.reads).toHaveLength(1);
    expect(current.reads[0]?.aborted).toBe(false);

    // The attachment answers for a conversation the list never holds.
    await expect(quitBackgroundCommandSummary(undefined, attachmentClient("aside", 0).client, undefined))
        .resolves.toMatchObject({ total: 0, unknown: false });
    await expect(quitBackgroundCommandSummary(undefined, attachmentClient("aside", 4).client, undefined))
        .resolves.toMatchObject({ total: 4, unknown: false });
});

test("@core quit reads two panes on one conversation once", async () => {
    const shared = attachmentClient("shared", 2);
    const twin = attachmentClient("shared", 2);
    await expect(quitBackgroundCommandSummary(undefined, shared.client, twin.client))
        .resolves.toMatchObject({ total: 2, current: 2, other: 0, conversations: 1 });
    expect(shared.reads).toHaveLength(1);
    expect(twin.reads).toHaveLength(0);
});

test("@core quit counts all distinct hidden pane attachments", async () => {
    const current = attachmentClient("main", 1);
    const first = attachmentClient("first", 2);
    const second = attachmentClient("second", 3);
    const duplicate = attachmentClient("first", 9);
    const unknown = attachmentClient("unknown", new Error("closed"));
    await expect(quitBackgroundCommandSummary(undefined, current.client, first.client, [
        second.client, duplicate.client, unknown.client,
    ])).resolves.toMatchObject({
        total: 6,
        current: 1,
        other: 5,
        conversations: 3,
        message: "6 background commands are running in 3 conversations.",
        unknown: true,
    });
    expect(duplicate.reads).toHaveLength(0);
    expect(second.reads).toHaveLength(1);
    expect(unknown.reads).toHaveLength(1);
});

test("@core quit counts a failed or timed-out attachment read as unknown without asking the list", async () => {
    let listed = 0;
    const list: ListSessionPage = async () => {
        listed += 1;
        return listedPage([{ id: "current", background_commands: 7 }]);
    };
    await expect(quitBackgroundCommandSummary(
        list,
        attachmentClient("current", new Error("Host has no background command count for this agent")).client,
        undefined,
    )).resolves.toMatchObject({ total: 0, unknown: true });

    const signalSeen = Promise.withResolvers<AbortSignal | undefined>();
    const hanging = createSettingsAnsweringClient({
        agentId: "current",
        model: "faux/test",
        readBackgroundCommandCount: (signal) => new Promise<number>((_resolve, reject) => {
            signalSeen.resolve(signal);
            signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        }),
    });
    const timed = quitBackgroundCommandSummary(list, hanging, undefined);
    const signal = await signalSeen.promise;
    expect(signal).toBeDefined();
    await expect(timed).resolves.toMatchObject({ total: 0, unknown: true });
    expect(signal?.aborted).toBe(true);
    expect(listed).toBe(0);

    await expect(quitBackgroundCommandSummary(
        list,
        attachmentClient("current", 2).client,
        attachmentClient("other", new Error("closed")).client,
    )).resolves.toMatchObject({ total: 2, current: 2, unknown: true });
});

test("@core quit uses the session list for a client on an older host and for a client with no conversation id", async () => {
    let listed = 0;
    const list: ListSessionPage = async () => {
        listed += 1;
        return listedPage([{ id: "current", background_commands: 2 }]);
    };
    await expect(quitBackgroundCommandSummary(list, listClient("current"), undefined))
        .resolves.toMatchObject({ total: 2, unknown: false });
    expect(listed).toBe(1);

    const withoutId = attachmentClient(undefined, 5);
    await expect(quitBackgroundCommandSummary(list, withoutId.client, undefined))
        .resolves.toMatchObject({ total: 0, unknown: false });
    expect(withoutId.reads).toHaveLength(0);
    expect(listed).toBe(1);
});

test("@core a listed conversation without the optional count has no running commands", async () => {
    await expect(currentBackgroundCommandCount(async () =>
        listedPage([{ id: "active" }]), "active")).resolves.toBe(0);
});

test("@core an unavailable pool worker makes the target count unknown", async () => {
    await expect(currentBackgroundCommandCount(async () =>
        listedPage([{ id: "active" }], undefined, ["worker-7"]), "active"))
        .rejects.toThrow("pool worker is unavailable");
});

test("@core a target missing from the completed host listing is unknown", async () => {
    await expect(currentBackgroundCommandCount(async () =>
        listedPage([{ id: "other" }]), "active"))
        .rejects.toThrow("missing from the host session list");
});

test("@core a failed page does not become a zero count", async () => {
    await expect(currentBackgroundCommandCount(async () => {
        throw new Error("host page failed");
    }, "active")).rejects.toThrow("host page failed");
});

test("@core paging stops at the bounded scan limit when the active id is absent", async () => {
    let requests = 0;
    await expect(currentBackgroundCommandCount(async () => {
        requests += 1;
        return listedPage([], `cursor-${requests}`);
    }, "active")).rejects.toThrow("within 5,000 sessions");
    expect(requests).toBe(100);
});
