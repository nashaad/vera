import { expect, test } from "bun:test";

import { runCli } from "../clients/cli/main.ts";
import { renderCommandHelp } from "../clients/cli/help.ts";
import { formatSessionStatus, runSessionCommand, sessionHostSockets, type SessionCommandDependencies } from "../clients/cli/session-command.ts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHostLockfile, HostProtocolMismatchError } from "../src/host/lockfile.ts";
import { HOST_MIN_COMPATIBLE_PROTOCOL_VERSION, HOST_PROTOCOL_VERSION } from "../src/host/protocol.ts";
import { AgentAttachError } from "../src/host/attached-client.ts";
import { AnswerRefusedError } from "../src/host/session-answer-client.ts";
import { SessionNameError } from "../src/host/session-control-client.ts";
import type { CompactResult } from "../src/host/session-compact-client.ts";
import { RewindRefusedError, type RewindPoint } from "../src/host/session-rewind-client.ts";
import type { RegisteredAgentSummary } from "../src/host/agent-registry.ts";
import type { SessionStatus } from "../src/host/session-status-client.ts";

const AGENT_ID = "agent-7f3c2a1e";

function agent(id: string, name?: string, workspace = "/work/voyage", title?: string): RegisteredAgentSummary {
    return {
        id,
        ...(name === undefined ? {} : { name }),
        ...(title === undefined ? {} : { title }),
        workspace,
        session_path: `/sessions/${id}.jsonl`,
        kind: "chat",
        status: "idle",
        live: true,
    } as unknown as RegisteredAgentSummary;
}

function fakes(overrides: Partial<SessionCommandDependencies> = {}) {
    const calls: Record<string, unknown[]> = {};
    const record = (name: string, value: unknown) => {
        (calls[name] ??= []).push(value);
    };
    const deps: SessionCommandDependencies = {
        start: async (options) => {
            record("start", options);
            return "agent-new";
        },
        send: async (agentId, text) => {
            record("send", { agentId, text });
            return "started";
        },
        answer: async (agentId, answer, requestPrefix) => {
            record("answer", { agentId, answer, requestPrefix });
        },
        interrupt: async (agentId, queue) => {
            record("interrupt", { agentId, queue });
        },
        changeModel: async (agentId, change) => {
            record("changeModel", { agentId, change });
        },
        status: async (agentId) => {
            record("status", agentId);
            return { state: "idle", subagentsRunning: 0, backgroundCommands: 0, queuedPrompts: 0, heldPrompts: 0 };
        },
        wait: async (agentId, timeoutMs) => {
            record("wait", { agentId, timeoutMs });
            return { outcome: "idle", status: { state: "idle", subagentsRunning: 0, backgroundCommands: 0, queuedPrompts: 0, heldPrompts: 0 } };
        },
        compact: async (agentId) => {
            record("compact", agentId);
            return { outcome: "compacted", before: 180000, after: 9000 };
        },
        listRewindPoints: async (agentId) => {
            record("listRewindPoints", agentId);
            return [];
        },
        rewind: async (agentId, target) => {
            record("rewind", { agentId, target });
            return { prompt: "Chart the reef.\n", keptMessageCount: 4, setAsideMessageCount: 2 };
        },
        listAgents: async () => [agent(AGENT_ID, "lookout")],
        listPage: async () => ({ agents: [agent(AGENT_ID, "lookout")] }),
        libraryModel: async (workspace, ref) => {
            record("libraryModel", { workspace, ref });
            if (ref === "terra") return "openai-codex/gpt-6.1-terra";
            return ref === "openrouter/nope/ghost-ship" ? undefined : ref;
        },
        readFile: async (path) => {
            record("readFile", path);
            return "from file\n";
        },
        readStdin: async () => "from stdin",
        ...overrides,
    };
    return { deps, calls };
}

function run(args: string[], deps: SessionCommandDependencies) {
    const out: string[] = [];
    const err: string[] = [];
    return {
        out,
        err,
        code: () => runSessionCommand(args, deps, { write: (text: string) => out.push(text) }, { write: (text: string) => err.push(text) }),
    };
}

test("@core vera session send hands the exact text to the host and prints its outcome", async () => {
    const { deps, calls } = fakes();
    deps.send = async (agentId, text) => {
        calls.send = [{ agentId, text }];
        return "queued";
    };
    const result = run(["send", AGENT_ID, "Chart the reef.  "], deps);
    expect(await result.code()).toBe(0);
    expect(calls.send).toEqual([{ agentId: AGENT_ID, text: "Chart the reef.  " }]);
    expect(result.out.join("")).toBe("queued\n");
});

test("@core vera session start prints only the agent id and resolves the workspace", async () => {
    const { deps, calls } = fakes();
    const result = run(["start", "--workspace", "voyage", "--model", "deepseek/deepseek-flash", "--effort", "high", "--name", "lookout", "--permission-mode", "auto", "--agent", "scout"], deps);
    expect(await result.code()).toBe(0);
    expect(result.out).toEqual(["agent-new\n"]);
    expect(calls.start).toEqual([{
        workspace: `${process.cwd()}/voyage`,
        model: "deepseek/deepseek-flash",
        effort: "high",
        name: "lookout",
        approvalMode: "auto",
        agent: "scout",
    }]);
});

test("vera session start defaults the workspace to the current folder", async () => {
    const { deps, calls } = fakes();
    expect(await run(["start"], deps).code()).toBe(0);
    expect(calls.start).toEqual([{ workspace: process.cwd() }]);
});

test("send reads --file and - (stdin) exactly as given", async () => {
    const fileRun = fakes();
    expect(await run(["send", AGENT_ID, "--file", "orders.md"], fileRun.deps).code()).toBe(0);
    expect(fileRun.calls.readFile).toEqual(["orders.md"]);
    expect(fileRun.calls.send).toEqual([{ agentId: AGENT_ID, text: "from file\n" }]);

    const stdinRun = fakes();
    expect(await run(["send", AGENT_ID, "-"], stdinRun.deps).code()).toBe(0);
    expect(stdinRun.calls.send).toEqual([{ agentId: AGENT_ID, text: "from stdin" }]);
});

test("answer maps approve, deny with notes, choice by id or label and --text", async () => {
    const { deps, calls } = fakes();
    expect(await run(["answer", AGENT_ID, "approve"], deps).code()).toBe(0);
    expect(await run(["answer", AGENT_ID, "deny", "--notes", "Not the powder room."], deps).code()).toBe(0);
    expect(await run(["answer", AGENT_ID, "underscore", "--request", "abc"], deps).code()).toBe(0);
    expect(await run(["answer", AGENT_ID, "--text", "Use the old map."], deps).code()).toBe(0);
    expect(calls.answer).toEqual([
        { agentId: AGENT_ID, answer: { kind: "approve" }, requestPrefix: undefined },
        { agentId: AGENT_ID, answer: { kind: "deny", notes: "Not the powder room." }, requestPrefix: undefined },
        { agentId: AGENT_ID, answer: { kind: "choice", choice: "underscore" }, requestPrefix: "abc" },
        { agentId: AGENT_ID, answer: { kind: "text", text: "Use the old map." }, requestPrefix: undefined },
    ]);
});

test("answer refused by the host exits 1 with its reason", async () => {
    const { deps } = fakes({
        answer: async () => {
            throw new AnswerRefusedError("nothing is waiting for an answer");
        },
    });
    const result = run(["answer", AGENT_ID, "approve"], deps);
    expect(await result.code()).toBe(1);
    expect(result.err.join("")).toBe("nothing is waiting for an answer\n");
    expect(result.out).toEqual([]);
});

test("interrupt defaults to keeping the queue and accepts send or clear", async () => {
    const { deps, calls } = fakes();
    expect(await run(["interrupt", AGENT_ID], deps).code()).toBe(0);
    expect(await run(["interrupt", AGENT_ID, "--queue", "send"], deps).code()).toBe(0);
    expect(await run(["interrupt", AGENT_ID, "--queue", "clear"], deps).code()).toBe(0);
    expect(calls.interrupt).toEqual([
        { agentId: AGENT_ID, queue: "keep" },
        { agentId: AGENT_ID, queue: "send" },
        { agentId: AGENT_ID, queue: "clear" },
    ]);
});

test("model passes only the flags given and needs at least one", async () => {
    const { deps, calls } = fakes();
    const result = run(["model", AGENT_ID, "--model", "openai-codex/gpt-6.1-terra", "--effort", "xhigh"], deps);
    expect(await result.code()).toBe(0);
    expect(result.out).toEqual([]);
    expect(calls.changeModel).toEqual([{ agentId: AGENT_ID, change: { model: "openai-codex/gpt-6.1-terra", effort: "xhigh" } }]);
    expect(await run(["model", AGENT_ID, "--effort", "high"], deps).code()).toBe(0);
    expect(calls.changeModel?.[1]).toEqual({ agentId: AGENT_ID, change: { effort: "high" } });
    expect(await run(["model", AGENT_ID], deps).code()).toBe(2);
});

test("model refuses a model outside the session workspace's library before sending", async () => {
    const { deps, calls } = fakes();
    const result = run(["model", "lookout", "--model", "openrouter/nope/ghost-ship"], deps);
    expect(await result.code()).toBe(1);
    expect(result.err.join("")).toContain("openrouter/nope/ghost-ship is not in the library");
    expect(calls.libraryModel).toEqual([{ workspace: "/work/voyage", ref: "openrouter/nope/ghost-ship" }]);
    expect(calls.changeModel).toBeUndefined();
});

test("model sends the library name's provider/model", async () => {
    const { deps, calls } = fakes();
    expect(await run(["model", "lookout", "--model", "terra"], deps).code()).toBe(0);
    expect(calls.changeModel).toEqual([{ agentId: AGENT_ID, change: { model: "openai-codex/gpt-6.1-terra" } }]);
});

test("status prints the state first and omits unknown facts", () => {
    expect(formatSessionStatus({ state: "idle", subagentsRunning: 0, backgroundCommands: 0, queuedPrompts: 0, heldPrompts: 0 }))
        .toBe("idle subagents=0 commands=0 queued=0\n");
});

test("status prints context, spend, counts and the pending request", () => {
    const status: SessionStatus = {
        state: "waiting",
        contextTokens: 12000,
        contextCapacity: 200000,
        spendUsd: 0.12345,
        subagentsRunning: 2,
        backgroundCommands: 1,
        queuedPrompts: 3,
        heldPrompts: 0,
        pending: { requestId: "0123456789abcdef", kind: "approval", summary: "bash {\"cmd\":\"ls\"}" },
    };
    expect(formatSessionStatus(status)).toBe(
        "waiting context=12000/200000 spend=0.1235 subagents=2 commands=1 queued=3 approval request=01234567 bash {\"cmd\":\"ls\"}\n",
    );
    expect(formatSessionStatus({ ...status, contextCapacity: undefined, spendUsd: undefined, pending: undefined }))
        .toBe("waiting context=12000 subagents=2 commands=1 queued=3\n");
});

test("status prints one line through the command", async () => {
    const { deps, calls } = fakes();
    deps.status = async (agentId) => {
        calls.status = [agentId];
        return {
            state: "working",
            subagentsRunning: 0,
            backgroundCommands: 0,
            queuedPrompts: 0,
            heldPrompts: 0,
            pending: { requestId: "req-question-1", kind: "question", summary: "Which map?\nThe old one" },
        };
    };
    const result = run(["status", "lookout"], deps);
    expect(await result.code()).toBe(0);
    expect(calls.status).toEqual([AGENT_ID]);
    expect(result.out).toEqual(["working subagents=0 commands=0 queued=0 question request=req-ques Which map? The old one\n"]);
});

test("names resolve by exact name, prefix, and ambiguity exits 1 with candidates", async () => {
    const agents = [agent("agent-aaa1", "lookout"), agent("agent-bbb2", "rover"), agent("agent-bbb3", "rover")];
    const { deps, calls } = fakes({ listAgents: async () => agents });
    expect(await run(["status", "lookout"], deps).code()).toBe(0);
    expect(calls.status).toEqual(["agent-aaa1"]);
    expect(await run(["status", "agent-aaa"], deps).code()).toBe(0);
    expect(calls.status).toEqual(["agent-aaa1", "agent-aaa1"]);
    const result = run(["status", "rover"], deps);
    expect(await result.code()).toBe(1);
    expect(result.err.join("")).toContain("agent-bbb2");
    expect(result.err.join("")).toContain("agent-bbb3");
});

test("a session name set at start resolves, and a shared one exits 1 with the titles and ids", async () => {
    const agents = [
        agent("agent-aaa1", "vivid-summit:1", "/work/voyage", "crow-deck"),
        agent("agent-bbb2", "calm-reef:2", "/work/voyage", "gull-watch"),
        agent("agent-bbb3", "calm-reef:3", "/work/voyage", "gull-watch"),
    ];
    const { deps, calls } = fakes({ listAgents: async () => agents });
    expect(await run(["status", "crow-deck"], deps).code()).toBe(0);
    expect(calls.status).toEqual(["agent-aaa1"]);
    const shared = run(["status", "gull-watch"], deps);
    expect(await shared.code()).toBe(1);
    expect(shared.err.join("")).toContain("gull-watch (agent-bbb2), gull-watch (agent-bbb3)");
});

test("start prints the new id even when the host refuses its name, then exits 1", async () => {
    const { deps } = fakes({
        start: async () => { throw new SessionNameError("Session name was rejected: invalid", "agent-new"); },
    });
    const result = run(["start", "--name", "crow"], deps);
    expect(await result.code()).toBe(1);
    expect(result.out).toEqual(["agent-new\n"]);
    expect(result.err.join("")).toContain("Session name was rejected");
});

test("start with a taken name exits 1 and prints no id", async () => {
    const { deps } = fakes({
        start: async () => {
            throw new Error("The live session agent-lookout already has the name lookout. Pick another name.");
        },
    });
    const result = run(["start", "--name", "lookout"], deps);
    expect(await result.code()).toBe(1);
    expect(result.out).toEqual([]);
    expect(result.err.join("")).toContain("agent-lookout already has the name lookout");
});

test("an unknown session exits 4 with one plain line", async () => {
    const { deps } = fakes({
        status: async () => {
            throw new AgentAttachError("Could not attach to agent agent-zzz: not_found", "not_found");
        },
    });
    const result = run(["status", "agent-zzz"], deps);
    expect(await result.code()).toBe(4);
    expect(result.err.join("")).toBe("No live session has the id agent-zzz. Run 'vera session list' to see them.\n");
});

test("a failing host call exits 1 with its message", async () => {
    const { deps } = fakes({ listAgents: async () => { throw new Error("No live Vera host"); } });
    const result = run(["status", AGENT_ID], deps);
    expect(await result.code()).toBe(1);
    expect(result.err.join("")).toBe("No live Vera host\n");
});

test("list prints tab-separated live sessions and filters by resolved workspace", async () => {
    const pages = [
        { agents: [agent("agent-1", "lookout", "/work/voyage", "Crow's nest"), agent("agent-2", undefined, "/work/other")], nextCursor: "next" },
        { agents: [agent("agent-3", "rover", "/work/voyage/../voyage", "Rum run")] },
    ];
    const cursors: (string | undefined)[] = [];
    const { deps } = fakes({
        listPage: async (cursor) => {
            cursors.push(cursor);
            return pages[cursors.length - 1]!;
        },
    });
    const all = run(["list"], deps);
    expect(await all.code()).toBe(0);
    expect(cursors).toEqual([undefined, "next"]);
    expect(all.out).toEqual([
        "agent-1\tidle\t/work/voyage\tCrow's nest\n",
        "agent-2\tidle\t/work/other\t\n",
        "agent-3\tidle\t/work/voyage/../voyage\tRum run\n",
    ]);

    cursors.length = 0;
    const filtered = run(["list", "--workspace", "/work/voyage"], fakes({
        listPage: async (cursor) => {
            cursors.push(cursor);
            return pages[cursors.length - 1]!;
        },
    }).deps);
    expect(await filtered.code()).toBe(0);
    expect(filtered.out).toEqual([
        "agent-1\tidle\t/work/voyage\tCrow's nest\n",
        "agent-3\tidle\t/work/voyage/../voyage\tRum run\n",
    ]);
});

test("list stops at 500 rows and says more sessions were not shown", async () => {
    const many = Array.from({ length: 600 }, (_, index) => agent(`agent-${index}`));
    const { deps } = fakes({
        listPage: async () => ({ agents: many }),
    });
    const result = run(["list"], deps);
    expect(await result.code()).toBe(0);
    expect(result.out.length).toBe(501);
    expect(result.out.at(-1)).toBe("more sessions not shown\n");
});

test("usage errors exit 2 and print the verb's usage row", async () => {
    const { deps } = fakes();
    const cases: [string[], string][] = [
        [[], "vera session start"],
        [["send"], "vera session send"],
        [["send", AGENT_ID, "text", "--file", "x"], "vera session send"],
        [["answer", AGENT_ID], "vera session answer"],
        [["answer", AGENT_ID, "approve", "--notes", "no"], "vera session answer"],
        [["interrupt", AGENT_ID, "--queue", "later"], "vera session interrupt"],
        [["status"], "vera session status"],
        [["list", "extra"], "vera session list"],
        [["start", "--bogus", "x"], "vera session start"],
        [["sideways", AGENT_ID], "vera session"],
    ];
    for (const [args, prefix] of cases) {
        const result = run(args, deps);
        expect(await result.code()).toBe(2);
        expect(result.err.length).toBeGreaterThan(0);
        expect(result.err.every((line) => line.startsWith("usage: vera session"))).toBe(true);
        expect(result.err.join("")).toContain(prefix);
    }
});

test("vera session dispatches through runCli with injected operations", async () => {
    const out: string[] = [];
    const err: string[] = [];
    const { deps } = fakes({ status: async () => ({ state: "idle", subagentsRunning: 0, backgroundCommands: 0, queuedPrompts: 0, heldPrompts: 0 }) });
    const code = await runCli(["session", "status", "lookout"], {
        stdout: { write: (text: string) => out.push(text) },
        stderr: { write: (text: string) => err.push(text) },
        sessionCommand: deps,
    });
    expect(code).toBe(0);
    expect(out).toEqual(["idle subagents=0 commands=0 queued=0\n"]);
    expect(err).toEqual([]);
});

test("@core vera session compact prints the counts of a compaction", async () => {
    const { deps, calls } = fakes();
    const result = run(["compact", AGENT_ID], deps);
    expect(await result.code()).toBe(0);
    expect(calls.compact).toEqual([AGENT_ID]);
    expect(result.out).toEqual(["compacted before=180000 after=9000\n"]);
    expect(result.err).toEqual([]);
});

test("compact omits a count the host did not report", async () => {
    const outcomes: CompactResult[] = [{ outcome: "compacted", after: 9000 }, { outcome: "compacted" }];
    const { deps } = fakes();
    deps.compact = async () => outcomes.shift()!;
    expect(await run(["compact", AGENT_ID], deps).code()).toBe(0);
    const bare = run(["compact", AGENT_ID], deps);
    expect(await bare.code()).toBe(0);
    expect(bare.out).toEqual(["compacted\n"]);
});

test("compact prints not_needed and exits 0", async () => {
    const { deps } = fakes({ compact: async () => ({ outcome: "not_needed" }) });
    const result = run(["compact", AGENT_ID], deps);
    expect(await result.code()).toBe(0);
    expect(result.out).toEqual(["not_needed\n"]);
});

test("compact failure outcomes print the outcome and reason to stderr and exit 1", async () => {
    const cases: [CompactResult, string][] = [
        [{ outcome: "no_boundary", reason: "no turn to cut at" }, "no_boundary: no turn to cut at\n"],
        [{ outcome: "rejected", reason: "model refused\nsecond line" }, "rejected: model refused second line\n"],
        [{ outcome: "busy" }, "busy\n"],
        [{ outcome: "unavailable" }, "unavailable\n"],
        [{ outcome: "cancelled" }, "cancelled\n"],
    ];
    for (const [compactResult, message] of cases) {
        const { deps } = fakes({ compact: async () => compactResult });
        const result = run(["compact", AGENT_ID], deps);
        expect(await result.code()).toBe(1);
        expect(result.err.join("")).toBe(message);
        expect(result.out).toEqual([]);
    }
});

test("compact resolves names and maps an unknown session to exit 4", async () => {
    const { deps, calls } = fakes();
    expect(await run(["compact", "lookout"], deps).code()).toBe(0);
    expect(calls.compact).toEqual([AGENT_ID]);
    deps.compact = async () => {
        throw new AgentAttachError("Could not attach to agent agent-zzz: not_found", "not_found");
    };
    expect(await run(["compact", "agent-zzz"], deps).code()).toBe(4);
});

const REWIND_POINTS: RewindPoint[] = [
    { number: 1, userMessageId: "m1", timestamp: "2026-12-14T09:00:00Z", prompt: "First\nprompt" },
    { number: 2, userMessageId: "m2", timestamp: "2026-12-14T09:05:00Z", prompt: `  ${"x".repeat(250)}  ` },
];

test("rewind --list prints one tab-separated line per prompt, oldest first, previews cut to 200 characters", async () => {
    const { deps, calls } = fakes({
        listRewindPoints: async (agentId) => {
            calls.listRewindPoints = [agentId];
            return REWIND_POINTS;
        },
    });
    const result = run(["rewind", AGENT_ID, "--list"], deps);
    expect(await result.code()).toBe(0);
    expect(calls.listRewindPoints).toEqual([AGENT_ID]);
    expect(result.out).toEqual([
        "1\t2026-12-14T09:00:00Z\tFirst prompt\n",
        `2\t2026-12-14T09:05:00Z\t${"x".repeat(200)}\n`,
    ]);
});

test("rewind --list prints nothing when there are no prompts", async () => {
    const { deps } = fakes({ listRewindPoints: async () => [] });
    const result = run(["rewind", AGENT_ID, "--list"], deps);
    expect(await result.code()).toBe(0);
    expect(result.out).toEqual([]);
});

test("rewind prints the removed prompt verbatim and adds a trailing newline only when missing", async () => {
    const multiline = "Line one\n  indented line two";
    const { deps, calls } = fakes({
        rewind: async (agentId, target) => {
            calls.rewind = [{ agentId, target }];
            return { prompt: multiline, keptMessageCount: 2, setAsideMessageCount: 3 };
        },
    });
    const result = run(["rewind", AGENT_ID, "2"], deps);
    expect(await result.code()).toBe(0);
    expect(calls.rewind).toEqual([{ agentId: AGENT_ID, target: 2 }]);
    expect(result.out.join("")).toBe(`${multiline}\n`);

    const ending = fakes({
        rewind: async () => ({ prompt: "Done.\n", keptMessageCount: 0, setAsideMessageCount: 1 }),
    });
    const withNewline = run(["rewind", AGENT_ID, "last"], ending.deps);
    expect(await withNewline.code()).toBe(0);
    expect(withNewline.out.join("")).toBe("Done.\n");
});

test("rewind passes last through and rejects anything but a positive integer or last", async () => {
    const { deps, calls } = fakes();
    expect(await run(["rewind", AGENT_ID, "last"], deps).code()).toBe(0);
    expect(calls.rewind?.[0]).toEqual({ agentId: AGENT_ID, target: "last" });
    for (const bad of ["0", "-1", "1.5", "two", "1e3", "99999999999999999999"]) {
        const result = run(["rewind", AGENT_ID, bad], deps);
        expect(await result.code()).toBe(2);
        expect(result.err.join("")).toContain("vera session rewind");
    }
    expect(calls.rewind?.length).toBe(1);
});

test("rewind usage errors exit 2", async () => {
    const { deps } = fakes();
    const cases: string[][] = [
        ["rewind"],
        ["rewind", AGENT_ID],
        ["rewind", AGENT_ID, "--list", "2"],
        ["rewind", AGENT_ID, "--list", "last"],
        ["rewind", AGENT_ID, "1", "2"],
        ["rewind", AGENT_ID, "--list", "--list"],
        ["rewind", AGENT_ID, "1", "--bogus"],
    ];
    for (const args of cases) {
        const result = run(args, deps);
        expect(await result.code()).toBe(2);
        expect(result.err.join("")).toContain("vera session rewind");
    }
});

test("rewind refusal prints its message to stderr and exits 1", async () => {
    const { deps } = fakes({
        rewind: async () => {
            throw new RewindRefusedError("the session is running; interrupt it first");
        },
    });
    const result = run(["rewind", AGENT_ID, "1"], deps);
    expect(await result.code()).toBe(1);
    expect(result.err.join("")).toBe("the session is running; interrupt it first\n");
    expect(result.out).toEqual([]);
});

test("session help prints the rows for every verb with the manual page", () => {
    const help = renderCommandHelp("session", 200)!;
    for (const verb of ["start", "send", "answer", "interrupt", "model", "status", "wait", "list", "compact", "rewind"]) {
        expect(help).toContain(`vera session ${verb}`);
    }
    expect(help).toContain("session-commands.md");
});

test("@core session commands do not re-run as the host's release", async () => {
    const { deps } = fakes();
    const out: string[] = [];
    const code = await runCli(["session", "status", AGENT_ID], {
        stdout: { write: (text: string) => out.push(text) },
        stderr: { write() {} },
        dispatchToHostRelease: async () => {
            throw new Error("session commands must not dispatch");
        },
        sessionCommand: deps,
    });
    expect(code).toBe(0);
    expect(out.length).toBe(1);
});

async function lockedHost(protocolVersion: number) {
    const directory = await mkdtemp(join(tmpdir(), "vera-session-host-"));
    const socketPath = join(directory, "host.sock");
    const startedAt = new Date().toISOString();
    const lockfile = createHostLockfile({
        path: join(directory, "host.json"),
        socketPath,
        startedAt,
        buildId: "another-build",
        inspectSocket: async () => ({
            pid: process.pid,
            started_at: startedAt,
            protocol_version: protocolVersion,
            minimum_compatible_protocol_version: HOST_MIN_COMPATIBLE_PROTOCOL_VERSION,
            build_id: "another-build",
        }),
    });
    await lockfile.publish();
    return { directory, socketPath, lockfile };
}

test("@core session commands reach a live host of another build in the protocol range", async () => {
    const host = await lockedHost(HOST_PROTOCOL_VERSION);
    try {
        const started: string[] = [];
        const sockets = sessionHostSockets({
            lockfile: host.lockfile,
            startHost: async () => {
                started.push("start");
                return "/started.sock";
            },
        });
        expect(await sockets.live()).toBe(host.socketPath);
        expect(await sockets.start()).toBe(host.socketPath);
        expect(started).toEqual([]);
    } finally {
        await rm(host.directory, { recursive: true, force: true });
    }
});

test("@core session commands refuse a host outside the protocol range and name both versions", async () => {
    const host = await lockedHost(HOST_MIN_COMPATIBLE_PROTOCOL_VERSION - 1);
    try {
        const sockets = sessionHostSockets({ lockfile: host.lockfile, startHost: async () => "/started.sock" });
        const error = await sockets.live().catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(HostProtocolMismatchError);
        expect(String(error)).toContain(`protocol ${HOST_MIN_COMPATIBLE_PROTOCOL_VERSION - 1}`);
        expect(String(error)).toContain(`protocol ${HOST_PROTOCOL_VERSION}`);
    } finally {
        await rm(host.directory, { recursive: true, force: true });
    }
});

test("session start launches a host only when none is live", async () => {
    const sockets = sessionHostSockets({
        lockfile: { read: async () => undefined },
        startHost: async () => "/started.sock",
    });
    expect(await sockets.start()).toBe("/started.sock");
    await expect(sockets.live()).rejects.toThrow("No live Vera host");
});

test("@core wait prints the status line and exits 0 when the session is idle", async () => {
    const { deps, calls } = fakes();
    const result = run(["wait", "lookout"], deps);
    expect(await result.code()).toBe(0);
    expect(calls.wait).toEqual([{ agentId: AGENT_ID, timeoutMs: 3_600_000 }]);
    expect(result.out).toEqual(["idle subagents=0 commands=0 queued=0\n"]);
    expect(result.err).toEqual([]);
});

test("wait exits 3 with the status line when a request is open", async () => {
    const { deps } = fakes({
        wait: async () => ({
            outcome: "waiting",
            status: {
                state: "waiting",
                subagentsRunning: 0,
                backgroundCommands: 0,
                queuedPrompts: 0,
                heldPrompts: 0,
                pending: { requestId: "req-approval-1", kind: "approval", summary: "Write the chart" },
            },
        }),
    });
    const result = run(["wait", AGENT_ID], deps);
    expect(await result.code()).toBe(3);
    expect(result.out).toEqual(["waiting subagents=0 commands=0 queued=0 approval request=req-appr Write the chart\n"]);
});

test("wait exits 6 with the error on the status line when the last turn failed", async () => {
    const { deps } = fakes({
        wait: async () => ({
            outcome: "failed",
            status: {
                state: "idle",
                subagentsRunning: 0,
                backgroundCommands: 0,
                queuedPrompts: 1,
                heldPrompts: 1,
                failure: "Provider rate limit\nretry later",
            },
        }),
    });
    const result = run(["wait", AGENT_ID], deps);
    expect(await result.code()).toBe(6);
    expect(result.out).toEqual(["idle subagents=0 commands=0 queued=1 held=1 error=Provider rate limit retry later\n"]);
});

test("wait exits 4 with a message on stderr when the session is gone", async () => {
    const { deps } = fakes({ wait: async () => ({ outcome: "gone" }) });
    const result = run(["wait", "lookout"], deps);
    expect(await result.code()).toBe(4);
    expect(result.out).toEqual([]);
    expect(result.err.join("")).toBe("No live session has the id lookout. Run 'vera session list' to see them.\n");
});

test("wait exits 5 on timeout and passes --timeout as milliseconds", async () => {
    const waits: number[] = [];
    const { deps } = fakes({
        wait: async (_agentId, timeoutMs) => {
            waits.push(timeoutMs);
            return { outcome: "timeout" };
        },
    });
    expect(await run(["wait", AGENT_ID, "--timeout", "90s"], deps).code()).toBe(5);
    expect(await run(["wait", AGENT_ID, "--timeout", "10m"], deps).code()).toBe(5);
    expect(await run(["wait", AGENT_ID, "--timeout", "2"], deps).code()).toBe(5);
    expect(waits).toEqual([90_000, 600_000, 2_000]);
});

test("wait prints the status line on timeout when the host reports one", async () => {
    const { deps } = fakes({
        wait: async () => ({
            outcome: "timeout",
            status: { state: "working", subagentsRunning: 1, backgroundCommands: 0, queuedPrompts: 0, heldPrompts: 0 },
        }),
    });
    const result = run(["wait", AGENT_ID, "--timeout", "1h"], deps);
    expect(await result.code()).toBe(5);
    expect(result.out).toEqual(["working subagents=1 commands=0 queued=0\n"]);
});

test("wait rejects durations that are not a positive integer with an optional s, m or h, up to 24 hours", async () => {
    const { deps, calls } = fakes();
    for (const value of ["0", "1.5m", "25h", "5d", "-3", "", "10x", "24h1"]) {
        const result = run(["wait", AGENT_ID, "--timeout", value], deps);
        expect(await result.code()).toBe(2);
        expect(result.err.every((line) => line.startsWith("usage: vera session wait"))).toBe(true);
    }
    expect(await run(["wait", AGENT_ID, "--timeout", "24h"], deps).code()).toBe(0);
    expect(calls.wait).toEqual([{ agentId: AGENT_ID, timeoutMs: 86_400_000 }]);
});

test("an empty session id is a usage error for every verb that takes one", async () => {
    const { deps, calls } = fakes();
    for (const args of [["wait", ""], ["status", ""], ["send", "", "Caw"], ["interrupt", ""], ["compact", ""]]) {
        const result = run(args, deps);
        expect(await result.code()).toBe(2);
    }
    expect(calls.wait).toBeUndefined();
});

test("wait resolves a session name like status does", async () => {
    const { deps, calls } = fakes();
    expect(await run(["wait", "lookout"], deps).code()).toBe(0);
    expect(calls.wait).toEqual([{ agentId: AGENT_ID, timeoutMs: 3_600_000 }]);
});
