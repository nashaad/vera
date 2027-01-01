import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { EngineEventBus } from "../../src/engine/events.ts";
import { ToolHooks } from "../../src/engine/hooks.ts";
import { InboundCommandRouter } from "../../src/engine/inbound-command-router.ts";
import { createInProcessChannel } from "../../src/engine/message-channel.ts";
import { decideToolPermission, type DecideToolPermissionOptions } from "../../src/engine/permissions.ts";
import { createProtocolEncoder } from "../../src/engine/protocol.ts";
import { collectReviewerPathFacts } from "../../src/engine/reviewer-path-facts.ts";
import { runTurn, type RunTurnState } from "../../src/engine/run-turn.ts";
import { initBashParser } from "../../src/tools/bash-parser.ts";
import {
    emptyUsage,
    type AssistantMessage,
    type ModelAdapter,
    type ModelRequest,
} from "../../src/model/types.ts";
import { SessionStore } from "../../src/store/session-store.ts";
import { ToolRuntime } from "../../src/tools/runtime.ts";
import { compileSandboxPolicy } from "../../src/sandbox/policy.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";

const temporaryDirectories: string[] = [];

beforeAll(async () => {
    await initBashParser();
});

afterAll(() => {
    for (const directory of temporaryDirectories) {
        rmSync(directory, { recursive: true, force: true });
    }
});

function temporaryDirectory(): string {
    const directory = realpathSync(mkdtempSync(join(tmpdir(), "vera-turn-folder-")));
    temporaryDirectories.push(directory);
    return directory;
}

function decide(
    name: string,
    input: Record<string, string>,
    workspace: string,
    options: DecideToolPermissionOptions,
) {
    return decideToolPermission("ask", { id: "call-1", name, input }, workspace, [], options);
}

test("@core an added folder is placed like the workspace for file tools, shell and git", () => {
    const workspace = temporaryDirectory();
    const added = temporaryDirectory();
    const target = join(added, "f");
    const calls: [string, Record<string, string>][] = [
        ["write", { path: target, content: "x" }],
        ["read", { path: target }],
        ["bash", { command: `touch ${target}` }],
        ["bash", { command: `cd ${added} && git commit -m done` }],
    ];
    for (const [name, input] of calls) {
        const there = decide(name, input, workspace, { addedFolders: [added] });
        const workspaceInput = JSON.parse(JSON.stringify(input).replaceAll(added, workspace));
        const here = decide(name, workspaceInput, workspace, {});
        expect([name, there.behavior]).toEqual([name, here.behavior]);
    }
    expect(decide("write", { path: target, content: "x" }, workspace, {}).behavior).toBe("ask");
});

test("@core .git writes and deny rules still apply inside an added folder", () => {
    const workspace = temporaryDirectory();
    const added = temporaryDirectory();
    const options: DecideToolPermissionOptions = {
        addedFolders: [added],
        permissionRules: [{ name: "rules.0", when: { verb: "write", path: join(added, "secret") }, then: "deny" }],
    };

    expect(decide("write", { path: join(added, ".git", "config"), content: "x" }, workspace, options).behavior).toBe("ask");
    expect(decide("write", { path: join(added, "secret"), content: "x" }, workspace, options).behavior).toBe("deny");
});

test("@core deleting an added folder or its parent is refused like the workspace", () => {
    const workspace = temporaryDirectory();
    const parent = temporaryDirectory();
    const added = join(parent, "added");
    const remove = (command: string) => decide("bash", { command }, workspace, { addedFolders: [added] });

    for (const command of [`rm -rf ${added}`, `rm -rf ${parent}`, `rm -rf ${added}/*`, `cd ${added} && rm -rf .`]) {
        expect([command, remove(command).behavior]).toEqual([command, "deny"]);
    }
    expect(remove(`rm -rf ${join(added, "build")}`).behavior).not.toBe("deny");
});

test("@core the sandbox lets shell commands write an added folder, with its hooks protected", () => {
    const workspace = temporaryDirectory();
    const added = temporaryDirectory();
    const toolRuntime = new ToolRuntime(workspace);
    toolRuntime.sessionId = "chat";
    let folders: readonly string[] = [];
    toolRuntime.readAddedFolders = () => folders;

    expect(toolRuntime.sandboxIdentity()?.addedFolders).toBeUndefined();
    folders = [added];
    expect(toolRuntime.sandboxIdentity()?.addedFolders).toEqual([added]);

    const { filesystem } = compileSandboxPolicy({
        workspace,
        platform: "darwin",
        protectedFiles: [],
        protectedDirectories: [],
        otherCheckouts: [],
        addedFolders: [added],
        config: { enabled: true, network: "open", allowed_domains: [] },
        permissionRules: [],
    });
    expect(filesystem.allowWrite).toContain(added);
    expect(filesystem.denyWrite).toContain(join(added, ".git", "hooks"));
    expect(filesystem.denyWrite).toContain(join(added, ".git", "config"));
});

test("@core reviewer path facts place an added folder inside the workspace", async () => {
    const workspace = temporaryDirectory();
    const added = temporaryDirectory();
    const call = { id: "call-1", name: "write", input: { path: join(added, "f"), content: "x" } };

    const facts = await collectReviewerPathFacts(workspace, call, [], undefined, [added]);

    expect(facts.map((fact) => fact.scope)).toEqual(["workspace"]);
});

test("@core a running chat uses an added folder, tells the model once, and asks again after removal", async () => {
    const chat = await startChat();
    writeFileSync(join(chat.added, "AGENTS.md"), "MARKER-FROM-ADDED-FOLDER");

    await chat.store.addFolder(chat.added);
    const first = await chat.turn(writeCall("write-1", join(chat.added, "one")));
    const second = await chat.turn(writeCall("write-2", join(chat.added, "two")));
    await chat.store.removeFolder(chat.added);
    const third = await chat.turn(writeCall("write-3", join(chat.added, "three")));

    expect([first.asked, second.asked, third.asked]).toEqual([false, false, true]);
    expect(readFileSync(join(chat.added, "one"), "utf8")).toBe("hello");
    expect(existsSync(join(chat.added, "three"))).toBe(false);
    const added = `The user added ${chat.added} to this session's folders.`;
    const removed = `The user removed ${chat.added} from this session's folders.`;
    const sent = userTexts(chat.requests.at(-1)!);
    expect(sent.filter((text) => text === added)).toHaveLength(1);
    expect(sent.filter((text) => text === removed)).toHaveLength(1);
    expect(userTexts(chat.requests[0]!)).toContain(added);
    expect(chat.requests.map((request) => request.systemPrompt)).not.toContainEqual(
        expect.stringContaining("MARKER-FROM-ADDED-FOLDER"),
    );
    expect(chat.requests.at(-1)!.systemPrompt).toBe(chat.requests[0]!.systemPrompt);
});

test("@core a folder added while a turn runs applies from the next tool call", async () => {
    const chat = await startChat();
    const target = join(chat.added, "later");

    const result = await chat.turn(
        writeCall("write-1", join(chat.workspace, "first")),
        writeCall("write-2", target),
        { beforeSecondRequest: () => chat.store.addFolder(chat.added) },
    );

    expect(result.asked).toBe(false);
    expect(readFileSync(target, "utf8")).toBe("hello");
    expect(userTexts(chat.requests[1]!)).not.toContain(`The user added ${chat.added} to this session's folders.`);
    expect(userTexts(chat.requests[2]!)).toContain(`The user added ${chat.added} to this session's folders.`);
});

function writeCall(id: string, path: string): AssistantMessage {
    return {
        role: "assistant",
        content: [{ type: "tool_call", id, name: "write", input: { path, content: "hello" } }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
}

function done(): AssistantMessage {
    return {
        role: "assistant",
        content: [{ type: "text", text: "done" }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
}

function userTexts(request: ModelRequest): string[] {
    return request.messages.flatMap((message) => message.role === "user"
        ? message.content.flatMap((block) => block.type === "text" ? [block.text] : [])
        : []);
}

// One chat in ask mode over a real store. A tool call that asks is refused.
async function startChat() {
    const workspace = temporaryDirectory();
    const added = temporaryDirectory();
    const home = temporaryDirectory();
    mkdirSync(join(home, "sessions"));
    const store = await SessionStore.create(join(home, "sessions", "chat.jsonl"), {
        sessionId: "chat",
        cwd: workspace,
    });
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    events.subscribe(createProtocolEncoder(channel.engine));
    const state: RunTurnState = {
        turnRole: "lead",
        messages: [],
        store,
        toolRuntime: new ToolRuntime(workspace),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks: new ToolHooks(),
        approvalMode: "ask",
    };
    const requests: ModelRequest[] = [];
    let prompts = 0;

    async function turn(
        ...script: (AssistantMessage | { beforeSecondRequest: () => Promise<unknown> })[]
    ): Promise<{ asked: boolean }> {
        const responses = script.filter((item): item is AssistantMessage => "role" in item);
        const hook = script.find((item) => !("role" in item)) as
            | { beforeSecondRequest: () => Promise<unknown> }
            | undefined;
        const faux = new FauxAdapter([...responses, done()], { delayMs: 10 });
        let sent = 0;
        const adapter: ModelAdapter = {
            stream(request) {
                requests.push(structuredClone({ ...request, signal: undefined }));
                sent += 1;
                // The folder is added after the first request left, so the second tool call follows it.
                if (sent === 2) void hook?.beforeSecondRequest();
                return faux.stream(request);
            },
        };
        channel.client.send({ type: "prompt", content: `prompt ${++prompts}` });
        const running = runTurn(adapter, "test", state);
        let asked = false;
        while (true) {
            const update = await channel.client.receive();
            if (update.type === "ui_request") {
                asked = true;
                channel.client.send({
                    type: "ui_response",
                    requestId: update.requestId,
                    response: { type: "tool_approval", decision: "deny" },
                });
            }
            if (update.type === "turn_finished") break;
        }
        await running;
        return { asked };
    }

    return { workspace, added, store, requests, turn };
}
