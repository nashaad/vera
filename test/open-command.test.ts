import { expect, test } from "bun:test";

import { runOpenCommand, type OpenCommandDependencies } from "../clients/cli/open-command.ts";
import { CLI_COMMANDS } from "../clients/cli/help.ts";
import type { RegisteredAgentSummary } from "../src/host/agent-registry.ts";
import type { OpenItemClientOutcome } from "../src/host/open-item-client.ts";
import type { OpenTarget } from "../src/open-target.ts";

const CHAT_ID = "3f2b8c1e-5a4d-4e6f-9b0a-1c2d3e4f5a6b";
const OTHER_CHAT_ID = "9a8b7c6d-1111-4222-8333-444455556666";

interface Run {
    readonly code: number;
    readonly out: string;
    readonly err: string;
    readonly opened: OpenTarget[];
    readonly launched: string[];
    readonly lookedUpHost: { count: number };
}

function chat(id: string, name: string): RegisteredAgentSummary {
    return { id, name, kind: "interactive", status: "idle" } as unknown as RegisteredAgentSummary;
}

async function run(
    args: readonly string[],
    options: {
        readonly outcome?: OpenItemClientOutcome;
        readonly host?: boolean;
        readonly canLaunch?: boolean;
        readonly launchWorks?: boolean;
        readonly chats?: readonly RegisteredAgentSummary[];
    } = {},
): Promise<Run> {
    let out = "";
    let err = "";
    const opened: OpenTarget[] = [];
    const launched: string[] = [];
    const lookedUpHost = { count: 0 };
    const dependencies: OpenCommandDependencies = {
        findHost: async () => {
            lookedUpHost.count += 1;
            return options.host === false ? undefined : { socket_path: "/host.sock" };
        },
        listChats: async () => ({ agents: options.chats ?? [] }),
        openItem: async (_socket, target) => {
            opened.push(target);
            return options.outcome ?? { status: "opened" };
        },
        canLaunchApp: () => options.canLaunch ?? true,
        launchApp: async (link) => {
            launched.push(link);
            return options.launchWorks ?? true;
        },
    };
    const code = await runOpenCommand(args, dependencies, { write: (t) => { out += t; } }, { write: (t) => { err += t; } });
    return { code, out, err, opened, launched, lookedUpHost };
}

test("@core an opened item prints its id and exits 0", async () => {
    const result = await run(["mbp-324"]);
    expect(result).toMatchObject({ code: 0, out: "Opened mbp-324.\n", err: "" });
    expect(result.opened).toEqual([{ kind: "task", id: "mbp-324" }]);
});

test("a vera link opens the item it names", async () => {
    const result = await run(["vera://task/mbp-324"]);
    expect(result.opened).toEqual([{ kind: "task", id: "mbp-324" }]);
    expect(result.code).toBe(0);
});

test("a failed open prints the message on stderr and exits 1, without control characters", async () => {
    const result = await run(["mbp-324"], { outcome: { status: "failed", message: "No such\u001b[2J task" } });
    expect(result.code).toBe(1);
    expect(result.out).toBe("");
    expect(result.err).toBe("No such\\x1b[2J task\n");
});

test("no answer exits 1", async () => {
    const result = await run(["mbp-324"], { outcome: { status: "no_answer" } });
    expect(result).toMatchObject({ code: 1, err: "Vera did not answer in time.\n" });
    expect(result.launched).toEqual([]);
});

test("an older host exits 1 and does not start the app", async () => {
    const result = await run(["mbp-324"], { outcome: { status: "unsupported" } });
    expect(result).toMatchObject({
        code: 1,
        err: "The running Vera is older than this command. Restart Vera and try again.\n",
    });
    expect(result.launched).toEqual([]);
});

test("@core with no window the installed app is started with the link", async () => {
    const result = await run(["mbp-324"], { outcome: { status: "no_window" } });
    expect(result).toMatchObject({ code: 0, out: "Starting Vera to open mbp-324.\n" });
    expect(result.launched).toEqual(["vera://task/mbp-324"]);
});

test("with no host running the installed app is started with the link", async () => {
    const result = await run(["mbp-324"], { host: false });
    expect(result.code).toBe(0);
    expect(result.launched).toEqual(["vera://task/mbp-324"]);
    expect(result.opened).toEqual([]);
});

test("an unreachable host is treated as no host", async () => {
    const result = await run(["mbp-324"], { outcome: { status: "unreachable" } });
    expect(result.launched).toEqual(["vera://task/mbp-324"]);
});

test("when the installed app cannot be started, the command says what is missing", async () => {
    for (const options of [{ launchWorks: false }, { canLaunch: false }] as const) {
        const stopped = await run(["mbp-324"], { host: false, ...options });
        expect(stopped).toMatchObject({ code: 1, err: "The host is not running.\n", out: "" });
        const unreachable = await run(["mbp-324"], { outcome: { status: "unreachable" }, ...options });
        expect(unreachable).toMatchObject({ code: 1, err: "The host is not running.\n", out: "" });
        const noWindow = await run(["mbp-324"], { outcome: { status: "no_window" }, ...options });
        expect(noWindow).toMatchObject({ code: 1, err: "No Vera window is open.\n", out: "" });
    }
    expect((await run(["mbp-324"], { host: false, canLaunch: false })).launched).toEqual([]);
});

test("letter case and outer spaces are ignored in ids", async () => {
    const note = "note_01ARZ3NDEKTSV4RRFFQ69G5FAV";
    const task = { kind: "task", id: "mbp-324" } as const;
    for (const text of ["MBP-324", " mbp-324 ", "TASK:mbp-324", "VERA://Task/MBP-324"]) {
        expect((await run([text])).opened).toEqual([task]);
    }
    for (const text of [note.toLowerCase(), `NOTE:${note}`, `vera://note/${note.toLowerCase()}`]) {
        expect((await run([text])).opened).toEqual([{ kind: "note", id: note }]);
    }
});

test("letter case is ignored in a chat name, and an exact match wins", async () => {
    const chats = [chat(CHAT_ID, "Build"), chat(OTHER_CHAT_ID, "build")];
    expect((await run([" Build "], { chats })).opened).toEqual([{ kind: "chat", id: CHAT_ID }]);
    expect((await run(["build"], { chats })).opened).toEqual([{ kind: "chat", id: OTHER_CHAT_ID }]);
    const mixed = await run(["BUILD"], { chats });
    expect(mixed.opened).toEqual([]);
    expect(mixed.err).toContain("Ambiguous chat name BUILD: ");
    const titled = { ...chat(CHAT_ID, "sable"), title: "Fix the Reef Map" };
    expect((await run(["fix the reef map"], { chats: [titled] })).opened).toEqual([{ kind: "chat", id: CHAT_ID }]);
});

test("a chat name is resolved over the host's chat list", async () => {
    const result = await run(["build"], { chats: [chat(CHAT_ID, "build")] });
    expect(result.opened).toEqual([{ kind: "chat", id: CHAT_ID }]);
    expect(result.out).toBe(`Opened ${CHAT_ID}.\n`);
});

test("several chats with one name print the candidates and exit 1", async () => {
    const result = await run(["build"], { chats: [chat(CHAT_ID, "build"), chat(OTHER_CHAT_ID, "build")] });
    expect(result.code).toBe(1);
    expect(result.err).toContain(`build (${CHAT_ID}), build (${OTHER_CHAT_ID})`);
    expect(result.opened).toEqual([]);
});

test("text that names nothing prints that and exits 1", async () => {
    const unknown = await run(["nothing here"], { chats: [] });
    expect(unknown).toMatchObject({ code: 1, opened: [], launched: [], err: 'No task, note or chat is called "nothing here".\n' });
    const notLookedUp = await run(["nothing here"], { host: false });
    expect(notLookedUp).toMatchObject({
        code: 1, opened: [], launched: [],
        err: '"nothing here" is not an id, and a chat name can only be looked up while Vera is running.\n',
    });
});

test("a bad vera link is not tried as a chat name", async () => {
    const result = await run(["vera://task/mbp-324?x=1"], { chats: [chat(CHAT_ID, "vera://task/mbp-324?x=1")] });
    expect(result.code).toBe(1);
    expect(result.opened).toEqual([]);
});

test("the wrong number of arguments prints the usage", async () => {
    for (const args of [[], ["a", "b"]]) {
        const result = await run(args);
        expect(result).toMatchObject({ code: 1, err: "Usage: vera open <task, note or chat id | vera:// link>\n" });
    }
});

test("the command has a help row that points at its page", () => {
    expect(CLI_COMMANDS.find((row) => row.usage.startsWith("vera open"))).toMatchObject({
        docs: "open.md",
        description: "Open a task, note or chat in the desktop app",
    });
});
