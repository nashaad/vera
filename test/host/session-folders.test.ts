import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

import { parseClientCommand } from "../../src/engine/protocol.ts";
import { AgentRegistry } from "../../src/host/agent-registry.ts";
import { emptyUsage, type AssistantMessage } from "../../src/model/types.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";
import { parseAgentUpdateFrame } from "../../src/host/agent-update-wire.ts";
import { sessionFolderControl } from "../../src/host/session-folders.ts";
import { MAX_SESSION_ROOTS } from "../../src/store/session-roots.ts";
import { SessionStore } from "../../src/store/session-store.ts";

const directories: string[] = [];
let createdTestHome = false;

afterAll(() => {
    for (const directory of directories) rmSync(directory, { recursive: true, force: true });
    if (createdTestHome) rmSync(homedir(), { recursive: true, force: true });
});

async function session() {
    const directory = realpathSync(mkdtempSync(join(tmpdir(), "session-folders-")));
    directories.push(directory);
    const workspace = join(directory, "workspace");
    const extra = join(directory, "extra");
    mkdirSync(workspace);
    mkdirSync(extra);
    const store = await SessionStore.create(join(directory, "session.jsonl"), { sessionId: "crow", cwd: workspace });
    return { directory, workspace, extra, store, folders: sessionFolderControl(store) };
}

test("@core an existing directory is listed by its real path", async () => {
    const { directory, extra, folders } = await session();
    const link = join(directory, "link");
    symlinkSync(extra, link);
    expect(await folders.add(link)).toEqual({ ok: true, folders: [extra] });
    expect(await folders.add(extra)).toEqual({ ok: true, folders: [extra] });
    expect(folders.list()).toEqual([extra]);
});

test("a relative path is read from the session folder", async () => {
    const { workspace, extra, folders } = await session();
    expect(await folders.add(relative(workspace, extra))).toEqual({ ok: true, folders: [extra] });
});

test("the session folder itself is never listed", async () => {
    const { workspace, store, folders } = await session();
    expect(await folders.add(workspace)).toEqual({ ok: true, folders: [] });
    expect(await store.unannouncedFolderChanges()).toEqual([]);
});

test("@core protected and unusable paths are refused and the list is unchanged", async () => {
    const { directory, folders } = await session();
    if (!existsSync(homedir())) {
        mkdirSync(homedir(), { recursive: true });
        createdTestHome = true;
    }
    const file = join(directory, "file.txt");
    writeFileSync(file, "x");
    for (const [path, reason] of [
        ["", "invalid_path"],
        ["~", "home"],
        [homedir(), "home"],
        [dirname(homedir()), "contains_home"],
        ["/", "filesystem_root"],
        [process.env.VERA_HOME!, "vera_home"],
        [file, "not_a_directory"],
        [join(directory, "missing"), "missing"],
    ] as const) {
        expect(await folders.add(path)).toEqual({ ok: false, reason });
    }
    expect(folders.list()).toEqual([]);
});

test("a seventeenth folder is refused", async () => {
    const { directory, folders } = await session();
    for (let number = 0; number <= MAX_SESSION_ROOTS; number += 1) {
        const path = join(directory, `folder-${number}`);
        mkdirSync(path);
        const result = await folders.add(path);
        expect(result.ok).toBe(number < MAX_SESSION_ROOTS);
    }
    expect(folders.list()).toHaveLength(MAX_SESSION_ROOTS);
});

test("removing a folder that is not listed is refused; a deleted folder can still be removed", async () => {
    const { directory, extra, folders } = await session();
    await folders.add(extra);
    expect(await folders.remove(directory)).toEqual({ ok: false, reason: "not_listed" });
    expect(folders.list()).toEqual([extra]);
    rmSync(extra, { recursive: true });
    expect(await folders.remove(extra)).toEqual({ ok: true, folders: [] });
});

test("@core folder commands and replies cross the wire", () => {
    expect(parseClientCommand({ type: "list_session_folders", requestId: "r" }))
        .toEqual({ type: "list_session_folders", requestId: "r" });
    for (const type of ["add_session_folder", "remove_session_folder"]) {
        expect(parseClientCommand({ type, requestId: "r", path: "/a" })).toEqual({ type, requestId: "r", path: "/a" } as never);
        expect(parseClientCommand({ type, requestId: "r" })).toBeUndefined();
    }
    for (const update of [
        { type: "session_folders", requestId: "r", folders: ["/a"] },
        { type: "session_folder_rejected", requestId: "r", reason: "home" },
    ]) {
        expect(parseAgentUpdateFrame(update).kind).toBe("update");
    }
    expect(parseAgentUpdateFrame({ type: "session_folders", requestId: "r", folders: [1] }).kind).toBe("invalid");
});

test("@core a subagent spawned after a folder was added can write in it", async () => {
    const { directory, workspace, extra } = await session();
    const target = join(extra, "from-child");
    const adapter = new FauxAdapter([
        toolUse("spawn", "subagent", { description: "write the file" }),
        toolUse("write", "write", { path: target, content: "hello" }),
        reply("child done"),
        reply("parent done"),
    ]);
    const registry = new AgentRegistry({ createAdapter: () => adapter, model: "faux/test", approvalMode: "ask" });

    try {
        const agent = await registry.create({
            id: "parent",
            workspace,
            sessionPath: join(directory, "parent.jsonl"),
        });
        const attachment = agent.attach();
        attachment.send({ type: "add_session_folder", requestId: "add", path: extra });
        while ((await attachment.receive()).type !== "session_folders") {
            // Earlier updates are the history.
        }
        attachment.send({ type: "prompt", content: "delegate" });
        const asked: string[] = [];
        while (true) {
            const update = await attachment.receive();
            if (update.type === "ui_request") {
                asked.push(update.requestId);
                attachment.send({
                    type: "ui_response",
                    requestId: update.requestId,
                    response: { type: "tool_approval", decision: "deny" },
                });
            }
            if (update.type === "turn_finished") break;
        }

        expect(asked).toEqual([]);
        expect(readFileSync(target, "utf8")).toBe("hello");
    } finally {
        await registry.close();
    }
});

function toolUse(id: string, name: string, input: Record<string, string>): AssistantMessage {
    return {
        role: "assistant",
        content: [{ type: "tool_call", id, name, input }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
}

function reply(text: string): AssistantMessage {
    return {
        role: "assistant",
        content: [{ type: "text", text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
}
