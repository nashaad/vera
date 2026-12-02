import { expect, test } from "bun:test";
import type { ListSessionPage } from "../../clients/tui/background-command-count.ts";
import {
    beginQuitConfirmation,
    finishQuitConfirmation,
    quitConfirmIsOpen,
} from "../../clients/tui/main/quit-confirm.ts";
import type { TuiRuntime } from "../../clients/tui/main/runtime.ts";
import type { RegisteredAgentSummary } from "../../src/host/agent-registry.ts";
import type { TuiAgentClient } from "../../clients/tui/agent-client.ts";
import { createSettingsAnsweringClient } from "../support/settings-answering-client.ts";
import { startTuiQuitConfirmPicker } from "../../clients/tui/settings-picker-starters.ts";

function fakeRuntime(sessionCloseConfirm: unknown): {
    rt: TuiRuntime;
    destroyed: () => number;
} {
    let destroys = 0;
    const rt = {
        sessionCloseConfirm,
        keepRunningOnExit: undefined,
        renderer: { destroy: () => { destroys += 1; } },
    } as unknown as TuiRuntime;
    return { rt, destroyed: () => destroys };
}

test("@core Ctrl+C dispatch only applies while the quit prompt is open", () => {
    expect(quitConfirmIsOpen(fakeRuntime(undefined).rt)).toBe(false);
    expect(quitConfirmIsOpen(fakeRuntime(startTuiQuitConfirmPicker("1 background command is running.")).rt)).toBe(true);
});

test("@core quit prompt Ctrl+C stops the background commands and exits", () => {
    const { rt, destroyed } = fakeRuntime(startTuiQuitConfirmPicker("1 background command is running."));
    finishQuitConfirmation(rt, false);
    expect(rt.sessionCloseConfirm).toBeUndefined();
    expect(rt.keepRunningOnExit).toBe(false);
    expect(destroyed()).toBe(1);
});

test("@core quit prompt choice 2 keeps running and exits", () => {
    const { rt, destroyed } = fakeRuntime(startTuiQuitConfirmPicker("1 background command is running."));
    finishQuitConfirmation(rt, true);
    expect(rt.sessionCloseConfirm).toBeUndefined();
    expect(rt.keepRunningOnExit).toBe(true);
    expect(destroyed()).toBe(1);
});

interface QuitRuntimeOptions {
    readonly listSessionPage: ListSessionPage | undefined;
    readonly client?: TuiAgentClient;
    readonly hiddenClients?: readonly TuiAgentClient[];
}

function quitRuntime(options: QuitRuntimeOptions): { rt: TuiRuntime; destroyed: () => number } {
    let destroys = 0;
    const rt = {
        shuttingDown: false,
        sessionCloseConfirm: undefined,
        keepRunningOnExit: undefined,
        client: options.client ?? createSettingsAnsweringClient({ agentId: "main", model: "faux/test" }),
        sidebar: { isFocused: () => false },
        hostedSidebar: {
            pane: undefined,
            attachments: (options.hiddenClients ?? []).map((client) => ({ pane: { client } })),
        },
        dependencies: { listSessionPage: options.listSessionPage },
        renderer: { destroy: () => { destroys += 1; } },
    } as unknown as TuiRuntime;
    return { rt, destroyed: () => destroys };
}

function listing(...ids: readonly string[]): ListSessionPage {
    return async () => ({ agents: ids.map((id) => ({ id })) as RegisteredAgentSummary[] });
}

function attachmentAnswering(answer: number | Error): TuiAgentClient {
    return createSettingsAnsweringClient({
        agentId: "main",
        model: "faux/test",
        readBackgroundCommandCount: async () => {
            if (answer instanceof Error) throw answer;
            return answer;
        },
    });
}

test("@core quit with an unreadable count and no known command keeps the conversation running", async () => {
    for (const listSessionPage of [
        undefined,
        async () => { throw new Error("host unreachable"); },
        listing("elsewhere"),
    ]) {
        const { rt, destroyed } = quitRuntime({ listSessionPage });
        await beginQuitConfirmation(rt);
        expect(rt.keepRunningOnExit).toBe(true);
        expect(rt.sessionCloseConfirm).toBeUndefined();
        expect(destroyed()).toBe(1);
    }
});

test("@core quit with every count known to be zero stops as before", async () => {
    const { rt, destroyed } = quitRuntime({ listSessionPage: listing("main") });
    await beginQuitConfirmation(rt);
    expect(rt.keepRunningOnExit).toBeUndefined();
    expect(rt.sessionCloseConfirm).toBeUndefined();
    expect(destroyed()).toBe(1);
});

test("@core quit reads a conversation the host list never holds from its attachment", async () => {
    let listed = 0;
    const listSessionPage: ListSessionPage = async () => {
        listed += 1;
        return { agents: [] };
    };
    const { rt, destroyed } = quitRuntime({ listSessionPage, client: attachmentAnswering(0) });
    await beginQuitConfirmation(rt);
    expect(rt.keepRunningOnExit).toBeUndefined();
    expect(rt.sessionCloseConfirm).toBeUndefined();
    expect(destroyed()).toBe(1);
    expect(listed).toBe(0);
});

test("@core quit keeps running when a hidden pane count cannot be read", async () => {
    const hidden = createSettingsAnsweringClient({
        agentId: "hidden",
        model: "faux/test",
        readBackgroundCommandCount: async () => { throw new Error("closed"); },
    });
    const { rt, destroyed } = quitRuntime({
        listSessionPage: undefined,
        client: attachmentAnswering(0),
        hiddenClients: [hidden],
    });
    await beginQuitConfirmation(rt);
    expect(rt.keepRunningOnExit).toBe(true);
    expect(rt.sessionCloseConfirm).toBeUndefined();
    expect(destroyed()).toBe(1);
});

test("@core quit with an attachment that cannot answer keeps running and does not fall back to the list", async () => {
    let listed = 0;
    const listSessionPage: ListSessionPage = async () => {
        listed += 1;
        return { agents: [{ id: "main", background_commands: 9 } as RegisteredAgentSummary] };
    };
    const { rt, destroyed } = quitRuntime({
        listSessionPage,
        client: attachmentAnswering(new Error("Host has no background command count for this agent")),
    });
    await beginQuitConfirmation(rt);
    expect(rt.keepRunningOnExit).toBe(true);
    expect(destroyed()).toBe(1);
    expect(listed).toBe(0);
});
