import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { EngineEventBus } from "../../src/engine/events.ts";
import { InboundCommandRouter } from "../../src/engine/inbound-command-router.ts";
import { ToolHooks } from "../../src/engine/hooks.ts";
import { createInProcessChannel } from "../../src/engine/message-channel.ts";
import { bashTargetPaths, decideToolPermission } from "../../src/engine/permissions.ts";
import { createProtocolEncoder } from "../../src/engine/protocol.ts";
import { runTurn, type RunTurnState } from "../../src/engine/run-turn.ts";
import { emptyUsage, type AssistantMessage } from "../../src/model/types.ts";
import { initBashParser } from "../../src/tools/bash-parser.ts";
import { resolveRealTarget, resolveRealTargets } from "../../src/tools/real-target.ts";
import { ToolRuntime } from "../../src/tools/runtime.ts";
import type { RegisteredTool } from "../../src/tools/types.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";
import { InMemorySessionStore } from "../support/in-memory-session-store.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "vera-secret-links-")));
const workspace = join(root, "ship");
const home = join(root, "home");
const sshFolder = join(home, ".ssh");

beforeAll(async () => {
    await initBashParser();
    mkdirSync(workspace);
    mkdirSync(sshFolder, { recursive: true });
    writeFileSync(join(sshFolder, "id_rsa"), "buried treasure\n");
    writeFileSync(join(sshFolder, "work_key"), "buried treasure\n");
    writeFileSync(join(workspace, "plain.txt"), "buried treasure\n");
    symlinkSync(join(sshFolder, "id_rsa"), join(workspace, "notes.txt"));
    symlinkSync(sshFolder, join(workspace, "docs"));
    symlinkSync(join(workspace, "plain.txt"), join(workspace, ".env"));
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

async function shellBehaviors(command: string): Promise<string[]> {
    const toolCall = { id: "1", name: "bash", input: { command } };
    const realShellTargets = await resolveRealTargets(
        bashTargetPaths(toolCall, workspace, { homeDirectory: home }),
    );
    return ["readonly", "ask", "auto"].map((mode) =>
        decideToolPermission(mode, toolCall, workspace, [], {
            homeDirectory: home,
            realShellTargets,
        }).behavior
    );
}

for (const command of [
    "cat notes.txt",
    "head -n 1 < notes.txt",
    "cat docs/work_key",
    "cd ./docs && cat work_key",
    "cat docs/*",
    "cat docs/work*",
    "grep -r . docs",
    "rg . docs",
    "git diff --no-index plain.txt notes.txt",
    "cat .env",
]) {
    test(`@core the shell cannot reach a secret through a link: ${command}`, async () => {
        expect(await shellBehaviors(command)).toEqual(["deny", "deny", "deny"]);
    });
}

test("a shell read of a plain file beside the links still runs", async () => {
    expect(await shellBehaviors("cat plain.txt")).toEqual(["allow", "allow", "allow"]);
    expect(await shellBehaviors("grep buried plain.txt")).toEqual(["allow", "allow", "allow"]);
});

const viewImage: RegisteredTool = {
    definition: {
        name: "view_image",
        description: "View an image.",
        inputSchema: { type: "object", properties: { path: { type: "string" } } },
    },
    permissionInputs: [{ field: "path", kind: "path", verb: "read" }],
    execute: async () => ({ kind: "output", output: "opened the image", isError: false }),
};

for (const [name, path] of [
    ["read", "notes.txt"],
    ["read", "docs/work_key"],
    ["read", ".env"],
    ["grep", ".env"],
    ["view_image", "notes.txt"],
    ["view_image", "docs/work_key"],
] as const) {
    test(`@core the ${name} tool refuses the secret link ${path}`, async () => {
        const result = await toolResult(name, { path, pattern: "." });

        expect(result).toContain('"isError":true');
        expect(result).not.toContain("buried treasure");
        expect(result).not.toContain("opened the image");
    });
}

test("the read tool still reads a plain file beside the links", async () => {
    expect(await toolResult("read", { path: "plain.txt" })).toContain("buried treasure");
});

async function toolResult(
    name: string,
    input: Readonly<Record<string, unknown>>,
): Promise<string> {
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    events.subscribe(createProtocolEncoder(channel.engine));
    const state: RunTurnState = {
        messages: [],
        store: new InMemorySessionStore(),
        toolRuntime: new ToolRuntime(workspace),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "auto",
        turnRole: "lead",
        extensionTools: [viewImage],
    };
    const adapter = new FauxAdapter([
        response({ type: "tool_call", id: "1", name, input }, "tool_use"),
        response({ type: "text", text: "done" }, "stop"),
    ]);
    channel.client.send({ type: "prompt", content: "look" });
    const turn = runTurn(adapter, "test", state);
    while ((await channel.client.receive()).type !== "turn_finished") {
        // drain until the turn ends
    }
    await turn;
    return JSON.stringify(state.messages.filter(({ role }) => role === "tool_result"));
}

function response(
    content: AssistantMessage["content"][number],
    stopReason: AssistantMessage["stopReason"],
): AssistantMessage {
    return {
        role: "assistant",
        content: [content],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason,
    };
}

test("shared folders are resolved the same way as one path at a time", async () => {
    const paths = [
        "notes.txt", "docs/work_key", "docs/missing", "docs/../plain.txt", "plain.txt/under",
        "missing/deeper/file", "missing/../plain.txt", "docs/", "docs/..", ".",
    ].map((path) => `${join(root, "ship")}/${path}`);
    const together = await resolveRealTargets(paths);
    for (const path of paths) {
        expect(together.get(path)).toBe(await resolveRealTarget(path));
    }
});
