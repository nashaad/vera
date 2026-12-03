import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { saveTuiPersistedAgentPane } from "../../../clients/tui/theme-preference.ts";
import type { RegisteredAgentSummary } from "../../../src/host/agent-registry.ts";
import { HOST_CAPABILITY_AGENT_ATTACHMENT_RELEASE } from "../../../src/host/capabilities.ts";
import { createSettingsAnsweringClient } from "../../support/settings-answering-client.ts";
import { startTuiTestSession } from "../../support/tui-harness.ts";
import { createTuiResumeScenario } from "../../support/tui-resume-child.ts";

type Count = number | "unreadable";

// "attachment" is a host that answers the count itself; "list" is an older host.
type Route = "attachment" | "list";

interface QuitScenarioOptions {
    readonly main: Count;
    readonly sidebar?: Count;
    readonly route?: Route;
}

async function startQuitScenario(options: QuitScenarioOptions) {
    const route = options.route ?? "attachment";
    const home = mkdtempSync(join(tmpdir(), "vera-tui-quit-background-"));
    const scenario = createTuiResumeScenario({ home });
    const counts = new Map<string, Count>([["current-session-id", options.main]]);
    if (options.sidebar !== undefined) {
        counts.set("sidebar-session-id", options.sidebar);
        saveTuiPersistedAgentPane("current-session-id", {
            mainAgentId: "current-session-id",
            sidebarAgentId: "sidebar-session-id",
            owner: "vera.btw",
        }, join(home, ".vera", "tui.json"));
    }
    const released: string[] = [];
    let listed = 0;
    const makeClient = (id: string) => createSettingsAnsweringClient({
        agentId: id,
        model: "current-model",
        mode: "review",
        initialUpdates: id === "sidebar-session-id" ? [{
            type: "history", entries: [{ kind: "assistant", text: "SIDEBAR READY" }], seq: 0,
        }] : [],
        supportsHostCapability: (capability) => capability === HOST_CAPABILITY_AGENT_ATTACHMENT_RELEASE,
        ...(route === "list" ? {} : {
            readBackgroundCommandCount: async () => {
                const count = counts.get(id);
                if (count === undefined || count === "unreadable") throw new Error("host has no count");
                return count;
            },
        }),
        release: async (policy) => {
            released.push(options.sidebar === undefined ? policy : `${id}:${policy}`);
            return { outcome: "detached", remainingInteractiveClients: 0 };
        },
    });
    const session = await startTuiTestSession({
        home,
        dependencies: () => ({
            ...scenario.dependencies,
            client: makeClient("current-session-id"),
            ...(options.sidebar === undefined ? {} : { attachAgent: async () => makeClient("sidebar-session-id") }),
            // A conversation the host list never holds is the point of the attachment route.
            listSessionPage: async () => {
                listed += 1;
                if (route === "attachment") return { agents: [] };
                return {
                    agents: [...counts].flatMap(([id, count]) => {
                        if (count === "unreadable") return [];
                        return [{ id, background_commands: count } as RegisteredAgentSummary];
                    }),
                };
            },
        }),
    });
    if (options.sidebar === undefined) {
        await session.waitForVisiblePane("Start a conversation");
    } else {
        await session.waitForVisiblePane("SIDEBAR READY");
        session.sendKey("C-g");
        await session.waitForVisiblePane("Message Vera");
    }
    return { session, released, listed: () => listed };
}

async function pressQuit(session: Awaited<ReturnType<typeof startTuiTestSession>>) {
    session.sendKey("C-c");
    await session.waitForVisiblePane("Press Ctrl+C again to quit");
    session.sendKey("C-c");
}

for (const [choice, policy] of [["1", "stop_if_last"], ["2", "keep_running"]] as const) {
    test(`@core quit choice ${choice} releases the attachment with ${policy}`, async () => {
        const { session, released, listed } = await startQuitScenario({ main: 1 });
        try {
            await pressQuit(session);
            const pane = await session.waitForVisiblePane("Stop them and quit");
            expect(pane.replace(/\s+/g, " ")).toContain("1 background command is running in this conversation.");
            session.sendText(choice);
            await session.waitForSessionExit();
            expect(released).toEqual([policy]);
            expect(listed()).toBe(0);
        } finally {
            await session.close();
        }
    }, 15_000);
}

test("@core Escape cancels the quit confirmation without releasing the attachment", async () => {
    const { session, released } = await startQuitScenario({ main: 1 });
    try {
        await pressQuit(session);
        await session.waitForVisiblePane("Stop them and quit");
        session.sendKey("Escape");
        await session.waitForVisiblePaneWhere(
            (pane) => !pane.includes("Stop them and quit") && pane.includes("Message Vera"),
            "the quit confirmation to close",
        );
        expect(released).toEqual([]);
        await pressQuit(session);
        await session.waitForVisiblePane("Stop them and quit");
        session.sendText("2");
        await session.waitForSessionExit();
        expect(released).toEqual(["keep_running"]);
    } finally {
        await session.close();
    }
}, 15_000);

for (const example of [
    { current: 0, other: 2, message: "2 background commands are running in another conversation.", choice: "2", policy: "keep_running" },
    { current: 1, other: 2, message: "3 background commands are running in 2 conversations.", choice: "1", policy: "stop_if_last" },
] as const) {
    test(`@core quit counts a sidekick's commands with ${example.current} current commands`, async () => {
        const { session, released, listed } = await startQuitScenario({ main: example.current, sidebar: example.other });
        try {
            await pressQuit(session);
            const pane = await session.waitForVisiblePane("Stop them and quit");
            expect(pane.replace(/\s+/g, " ")).toContain(example.message);
            session.sendText(example.choice);
            await session.waitForSessionExit();
            expect(released).toEqual([
                `current-session-id:${example.policy}`,
                `sidebar-session-id:${example.policy}`,
            ]);
            expect(listed()).toBe(0);
        } finally {
            await session.close();
        }
    }, 15_000);
}

test("@core quit still asks about a known command when the sidekick's count cannot be read", async () => {
    const { session, released } = await startQuitScenario({ main: 1, sidebar: "unreadable" });
    try {
        await pressQuit(session);
        const pane = await session.waitForVisiblePane("Stop them and quit");
        expect(pane.replace(/\s+/g, " ")).toContain("1 background command is running in this conversation.");
        session.sendText("1");
        await session.waitForSessionExit();
        expect(released).toEqual(["current-session-id:stop_if_last", "sidebar-session-id:stop_if_last"]);
    } finally {
        await session.close();
    }
}, 15_000);

test("@core quitting a conversation the host list does not hold, with no commands, stops it as before", async () => {
    const { session, released, listed } = await startQuitScenario({ main: 0 });
    try {
        await pressQuit(session);
        await session.waitForSessionExit();
        expect(released).toEqual(["stop_if_last"]);
        expect(listed()).toBe(0);
    } finally {
        await session.close();
    }
}, 15_000);

test("@core quitting when the count cannot be read skips the confirmation and keeps running", async () => {
    const { session, released, listed } = await startQuitScenario({ main: "unreadable" });
    try {
        await pressQuit(session);
        await session.waitForSessionExit();
        expect(released).toEqual(["keep_running"]);
        expect(listed()).toBe(0);
    } finally {
        await session.close();
    }
}, 15_000);

test("@core an older host that cannot answer the count is read from the session list", async () => {
    const { session, released, listed } = await startQuitScenario({ main: 1, route: "list" });
    try {
        await pressQuit(session);
        const pane = await session.waitForVisiblePane("Stop them and quit");
        expect(pane.replace(/\s+/g, " ")).toContain("1 background command is running in this conversation.");
        session.sendText("1");
        await session.waitForSessionExit();
        expect(released).toEqual(["stop_if_last"]);
        expect(listed()).toBeGreaterThan(0);
    } finally {
        await session.close();
    }
}, 15_000);

test("@core an older host whose list lacks the conversation keeps running on quit", async () => {
    const { session, released } = await startQuitScenario({ main: "unreadable", route: "list" });
    try {
        await pressQuit(session);
        await session.waitForSessionExit();
        expect(released).toEqual(["keep_running"]);
    } finally {
        await session.close();
    }
}, 15_000);
