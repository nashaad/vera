import { expect, test } from "bun:test";
import type { IdentifiedTuiAgentClient } from "../../clients/tui/agent-client.ts";
import { TuiHostedSidebarAgent } from "../../clients/tui/hosted-sidebar-agent.ts";
import { newRightPaneChat } from "../../clients/tui/main/right-pane-new-chat.ts";
import type { TuiRuntime } from "../../clients/tui/main/runtime.ts";
import { MAX_RIGHT_PANE_TABS, TuiRightPaneState } from "../../clients/tui/right-pane-state.ts";

function client(agentId: string) {
    const calls = { detach: 0, close: 0 };
    const value: IdentifiedTuiAgentClient = {
        agentId,
        supportsHostCapability() { return true; },
        async send() {},
        receive: () => new Promise(() => {}),
        async detach() { calls.detach++; },
        close() { calls.close++; },
    };
    return { value, calls };
}

function fixture(branchAgent: NonNullable<TuiRuntime["dependencies"]["branchAgent"]>) {
    const hostedSidebar = new TuiHostedSidebarAgent({ onUpdate() {}, onFailure() {} });
    const rt = {
        client: client("primary").value,
        clientGeneration: 0,
        rightPane: new TuiRightPaneState(),
        hostedSidebar,
        dependencies: { branchAgent },
    } as unknown as TuiRuntime;
    const hooks = {
        activate() {},
        present(id: string) { rt.rightPane.openChat(id, id); },
    };
    return { rt, hooks, hostedSidebar };
}

test("fresh sidebar chat branches the primary readonly with hidden context", async () => {
    const next = client("crow");
    const args: unknown[][] = [];
    const { rt, hooks, hostedSidebar } = fixture(async (...values) => { args.push(values); return next.value; });
    expect(await newRightPaneChat(rt, hooks)).toEqual({ outcome: "opened", agentId: "crow" });
    expect(args).toHaveLength(1);
    expect(args[0]).toMatchObject(["primary", "readonly", "durable", [expect.objectContaining({ role: "user", internal: true, compactionBarrier: true })], true]);
    expect(hostedSidebar.attachments[0]).toMatchObject({ owner: "vera.btw", mention: "sidekick", initialApprovalMode: "readonly", modeLabel: "btw" });
    expect(hostedSidebar.attachments.map((item) => item.pane.client)).toEqual([next.value]);
    expect(rt.rightPane.selectedId).toBe("chat:crow");
});

test("capacity is reserved before concurrent branches", async () => {
    const wait = Promise.withResolvers<IdentifiedTuiAgentClient>();
    let calls = 0;
    const { rt, hooks } = fixture(() => { calls++; return wait.promise; });
    for (let i = 0; i < MAX_RIGHT_PANE_TABS - 1; i++) rt.rightPane.openDocument(`/crow-${i}`);
    const first = newRightPaneChat(rt, hooks);
    const second = await newRightPaneChat(rt, hooks);
    expect(second.outcome).toBe("failed");
    expect(calls).toBe(1);
    wait.resolve(client("crow").value);
    expect((await first).outcome).toBe("opened");
});

test("late branch detaches without switching the new primary", async () => {
    const wait = Promise.withResolvers<IdentifiedTuiAgentClient>();
    const next = client("crow");
    const { rt, hooks, hostedSidebar } = fixture(() => wait.promise);
    const result = newRightPaneChat(rt, hooks);
    rt.client = client("other").value;
    rt.clientGeneration++;
    wait.resolve(next.value);
    expect((await result).outcome).toBe("failed");
    expect(next.calls.detach).toBe(1);
    expect(hostedSidebar.attachments).toHaveLength(0);
    expect(rt.rightPane.tabs).toHaveLength(0);
});

test("concurrent side chats do not supersede one another", async () => {
    const first = Promise.withResolvers<IdentifiedTuiAgentClient>();
    const second = Promise.withResolvers<IdentifiedTuiAgentClient>();
    let calls = 0;
    const { rt, hooks, hostedSidebar } = fixture(() => (++calls === 1 ? first.promise : second.promise));
    const a = newRightPaneChat(rt, hooks);
    const b = newRightPaneChat(rt, hooks);
    first.resolve(client("crow").value);
    second.resolve(client("raven").value);
    expect((await a).outcome).toBe("opened");
    expect((await b).outcome).toBe("opened");
    expect(hostedSidebar.attachments.map((item) => item.pane.agentId).sort()).toEqual(["crow", "raven"]);
    expect(rt.rightPane.tabs).toHaveLength(2);
});

test("uncertain branch failure is actionable and never retried", async () => {
    let calls = 0;
    const { rt, hooks } = fixture(async () => { calls++; throw new Error("connection lost"); });
    const result = await newRightPaneChat(rt, hooks);
    expect(result.outcome).toBe("failed");
    if (result.outcome === "failed") expect(result.message).toContain("Check your conversations before creating another");
    expect(calls).toBe(1);
});

test("adoption failure reports the created conversation", async () => {
    const next = client("crow");
    const { rt, hooks, hostedSidebar } = fixture(async () => next.value);
    hooks.activate = () => { throw new Error("activation failed"); };
    const result = await newRightPaneChat(rt, hooks);
    expect(result.outcome).toBe("failed");
    if (result.outcome === "failed") expect(result.message).toContain("crow");
    expect(next.calls.close).toBe(1);
    expect(hostedSidebar.attachments).toHaveLength(0);
});
