import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { redactSecrets } from "../../src/tools/home-secrets.ts";
import { boundToolResult, executeToolCall } from "../../src/tools/execute.ts";
import { ToolRuntime } from "../../src/tools/runtime.ts";
import { captureBounded } from "../../src/tools/bounded-capture.ts";
import { ManagedProcessRegistry } from "../../src/tools/process-runtime.ts";
import { fetchReadablePage } from "../../src/tools/web-fetch.ts";
import type { ToolResultMessage } from "../../src/model/types.ts";

const API_KEY = "fake-api-key-0123456789";
const TOKEN = "fake-axiom-token-abcdef";
const ACCESS = "fake-access-token-zzzzzz";
const REFRESH = "fake-refresh-token-yyyyyy";

let root: string;
let home: string;
let workspace: string;
let previousHome: string | undefined;

beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "vera-secrets-"));
    home = join(root, "home");
    workspace = join(root, "work");
    await mkdir(join(home, "machine"), { recursive: true });
    await mkdir(workspace);
    await writeFile(join(home, "machine", "env"), [
        "# comment",
        `FAKE_API_KEY=${API_KEY}`,
        `AXIOM_TOKEN="${TOKEN}"`,
        "SHORT_KEY=abc",
        "LANG=en_US.UTF-8-long",
        "",
    ].join("\n"));
    await writeFile(join(home, "machine", "auth.json"), JSON.stringify({
        schema_version: 2,
        credentials: {
            codex: {
                type: "oauth",
                token: JSON.stringify({ access: ACCESS, refresh: REFRESH, accountId: "account-12345678", expires: 1999999999999 }),
            },
        },
    }));
    previousHome = process.env.VERA_HOME;
    process.env.VERA_HOME = home;
});

afterEach(async () => {
    if (previousHome === undefined) delete process.env.VERA_HOME;
    else process.env.VERA_HOME = previousHome;
    await rm(root, { recursive: true, force: true });
});

function run(name: string, input: Record<string, unknown>): Promise<ToolResultMessage> {
    return executeToolCall({ type: "tool_call", id: "call-1", name, input }, new ToolRuntime(workspace));
}

function textOf(result: ToolResultMessage): string {
    return result.content.map((block) => block.type === "text" ? block.text : "").join("");
}

test("@core secret values are replaced by name and other values are left alone", () => {
    const text = redactSecrets(`${API_KEY} ${TOKEN} ${ACCESS} ${REFRESH} abc en_US.UTF-8-long account-12345678 1999999999999`);
    expect(text).toBe(
        "[redacted FAKE_API_KEY] [redacted AXIOM_TOKEN] [redacted codex.token.access] "
        + "[redacted codex.token.refresh] abc en_US.UTF-8-long account-12345678 1999999999999",
    );
});

test("@core bash output is redacted on stdout, stderr and failure, with its environment unchanged", async () => {
    const machine = join(home, "machine");
    const result = await run("bash", {
        command: `cat '${machine}/env' '${machine}/auth.json'; echo ${API_KEY} >&2; exit 3`,
    });
    expect(result.isError).toBe(true);
    for (const value of [API_KEY, TOKEN, ACCESS, REFRESH]) expect(textOf(result)).not.toContain(value);
    expect(textOf(result)).toContain("FAKE_API_KEY=[redacted FAKE_API_KEY]");

    const runtime = new ToolRuntime(workspace, undefined, undefined, { FAKE_API_KEY: API_KEY });
    const length = await executeToolCall(
        { type: "tool_call", id: "call-2", name: "bash", input: { command: "printf %s \"${#FAKE_API_KEY}\"" } },
        runtime,
    );
    expect(textOf(length)).toBe(String(API_KEY.length));
});

test("@core appended, rotated and removed values stay redacted", async () => {
    redactSecrets("");
    const env = join(home, "machine", "env");
    await writeFile(env, `${await readFile(env, "utf8")}LATER_SECRET=fake-later-secret-1\n`);
    expect(redactSecrets("fake-later-secret-1")).toBe("[redacted LATER_SECRET]");

    await writeFile(join(home, "next.json"), JSON.stringify({
        schema_version: 2,
        credentials: { other: { type: "api_key", key: "fake-rotated-key-99" } },
    }));
    await rename(join(home, "next.json"), join(home, "machine", "auth.json"));
    expect(redactSecrets(`fake-rotated-key-99 ${ACCESS}`)).toBe("[redacted other.key] [redacted codex.token.access]");

    const removed = await run("bash", { command: `cat '${env}'; rm '${env}'` });
    expect(textOf(removed)).not.toContain(API_KEY);
});

test("@core read, write, edit and grep refuse the secret files by any path", async () => {
    await symlink(join(home, "machine", "env"), join(workspace, "link"));
    await symlink(join(home, "machine"), join(workspace, "folder-link"));
    const paths = [
        join(home, "machine", "env"),
        "../home/machine/auth.json",
        "link",
        "folder-link/env",
    ];
    const before = await readFile(join(home, "machine", "env"), "utf8");
    for (const path of paths) {
        for (const [name, input] of [
            ["read", { path }],
            ["write", { path, content: "gone" }],
            ["edit", { path, edits: [{ old_string: "a", new_string: "b" }] }],
            ["grep", { path, pattern: "fake" }],
        ] as const) {
            const result = await run(name, input);
            expect(result.isError).toBe(true);
            expect(textOf(result)).toStartWith("Refused: ");
        }
    }
    expect(await readFile(join(home, "machine", "env"), "utf8")).toBe(before);
    expect(textOf(await run("read", { path: "link" }))).toContain(">> '");
});

test("another home's secret files are refused, a project's machine/env is not", async () => {
    const other = join(root, "other-home");
    await mkdir(join(other, "machine"), { recursive: true });
    await mkdir(join(other, "runtime"));
    await writeFile(join(other, "machine", "env"), "X_KEY=fake-other-home-key\n");
    await mkdir(join(workspace, "machine"));
    await writeFile(join(workspace, "machine", "env"), "plain\n");

    expect(textOf(await run("read", { path: join(other, "machine", "env") }))).toStartWith("Refused: ");
    expect(textOf(await run("write", { path: join(other, "machine", "auth.json"), content: "{}" }))).toStartWith("Refused: ");
    expect(textOf(await run("read", { path: "machine/env" }))).toContain("plain");
});

test("@core grep over a parent folder skips the secret files of Vera homes below it", async () => {
    const other = join(root, ".vera-other");
    await mkdir(join(other, "machine"), { recursive: true });
    await writeFile(join(other, "machine", "env"), "X_KEY=fake-other-home-key\n");
    await writeFile(join(home, "note.txt"), "fake note\n");

    for (const path of [root, home, join(home, "machine"), other, join(other, "machine")]) {
        for (const glob of [undefined, "env"]) {
            const result = await run("grep", { path, pattern: "fake", output_mode: "content", ...(glob === undefined ? {} : { glob }) });
            expect(textOf(result)).not.toContain("fake-other-home-key");
            expect(textOf(result)).not.toContain("FAKE_API_KEY");
        }
    }
    expect(textOf(await run("grep", { path: root, pattern: "fake", output_mode: "content" }))).toContain("fake note");
});

test("@core grep searches a project's own machine/env files", async () => {
    await mkdir(join(workspace, "machine", "env"), { recursive: true });
    await writeFile(join(workspace, "machine", "env", "setup.txt"), "needle in folder\n");
    await mkdir(join(workspace, "app", "machine"), { recursive: true });
    await writeFile(join(workspace, "app", "machine", "env"), "needle in file\n");

    const text = textOf(await run("grep", { path: root, pattern: "needle", output_mode: "content" }));
    expect(text).toContain("needle in folder");
    expect(text).toContain("needle in file");
});

const PADDING = (length: number) => `head -c ${length} /dev/zero | tr '\\0' x`;
const FIRST_PART = API_KEY.slice(0, 10);
const LAST_PART = API_KEY.slice(-10);

async function processOutput(command: string, yieldAfterMs = 10_000): Promise<string> {
    const registry = new ManagedProcessRegistry();
    try {
        const result = await registry.scope("owner").run({
            command, cwd: workspace, env: { PATH: process.env.PATH ?? "" }, yieldAfterMs, interactive: false,
        });
        if (result.kind === "rejected") throw new Error(result.reason);
        return result.snapshot.output;
    } finally {
        await registry.close();
    }
}

test("@core a secret split by the kept head or tail of long output leaves no part behind", async () => {
    const atHeadEnd = await processOutput(`${PADDING(4096 - 10)}; printf ${API_KEY}; ${PADDING(100_000)}`);
    expect(atHeadEnd).toContain("bytes omitted");
    expect(atHeadEnd).not.toContain(FIRST_PART);

    const atTailStart = await processOutput(`${PADDING(100_000)}; printf ${API_KEY}; ${PADDING(65536 - 10)}`);
    expect(atTailStart).toContain("bytes omitted");
    expect(atTailStart).not.toContain(LAST_PART);
});

test("@core a running snapshot between two writes shows no part of a secret", async () => {
    const output = await processOutput(`printf 'seen ${FIRST_PART}'; sleep 5`, 1_000);
    expect(output).toStartWith("seen ");
    expect(output).not.toContain("fake");
});

test("@core a secret split by the observation tail leaves no part behind", async () => {
    let tail: string | undefined;
    const registry = new ManagedProcessRegistry({
        async onObservationStarted() {},
        async onObservationSettled(settlement) { tail = settlement.outputTail; },
    });
    try {
        await registry.scope("owner").run({
            command: `printf ${API_KEY}; ${PADDING(8192 - 10)}`,
            cwd: workspace,
            env: { PATH: process.env.PATH ?? "" },
            yieldAfterMs: 0,
            interactive: false,
            observation: { extensionId: "fake.extension", description: "watch" },
        });
        const deadline = Date.now() + 5_000;
        while (tail === undefined && Date.now() < deadline) await Bun.sleep(10);
        expect(tail).toStartWith("xxx");
    } finally {
        await registry.close();
    }
});

test("@core a secret split by a skill script's capture limit leaves no part behind", async () => {
    const stream = new Response(`${"x".repeat(90)}${API_KEY}${"y".repeat(200)}${API_KEY}${"z".repeat(90)}`).body!;
    const captured = await captureBounded(stream, 200, "stdout");
    expect(captured.truncated).toBe(true);
    expect(captured.text).not.toContain(FIRST_PART);
    expect(captured.text).not.toContain(LAST_PART);
});

test("@core a secret split by grep's long line cut leaves no part behind", async () => {
    // ripgrep prints "1:" before the line, and the cut counts it.
    await writeFile(join(workspace, "long.txt"), `needle${"x".repeat(2048 - "1:needle".length - 10)}${API_KEY}\n`);
    const text = textOf(await run("grep", { path: "long.txt", pattern: "needle", output_mode: "content" }));
    expect(text).toContain("line truncated");
    expect(text).not.toContain(FIRST_PART);
});

test("@core a secret split by web_fetch's character limit leaves no part behind", async () => {
    const page = await fetchReadablePage(
        "https://example.com/page",
        new AbortController().signal,
        async () => new Response(`${"x".repeat(50_000 - 10)}${API_KEY}`, { headers: { "content-type": "text/plain" } }),
        async () => [{ address: "93.184.216.34", family: 4 }],
    );
    expect(page).toContain("truncated at");
    expect(page).not.toContain(FIRST_PART);
});

test("@core diffs and spilled results carry no secret", async () => {
    await writeFile(join(workspace, "copy.txt"), `key ${API_KEY}\n`);
    const runtime = new ToolRuntime(workspace);
    await executeToolCall({ type: "tool_call", id: "r", name: "read", input: { path: "copy.txt" } }, runtime);
    const edited = await executeToolCall({
        type: "tool_call",
        id: "e",
        name: "edit",
        input: { path: "copy.txt", edits: [{ old_string: "key ", new_string: "old key " }] },
    }, runtime);
    expect(textOf(edited)).toContain("Applied");
    expect(edited.presentation?.kind).toBe("unified_diff");
    expect(JSON.stringify(edited)).not.toContain(API_KEY);

    let spilled = "";
    await boundToolResult(
        { type: "tool_call", id: "s", name: "bash", input: {} },
        { kind: "output", output: `${API_KEY}\n`.repeat(10_000), isError: false },
        { write: async (_, text) => { spilled = text; return "/spill"; } },
    );
    expect(spilled).toContain("[redacted FAKE_API_KEY]");
    expect(spilled).not.toContain(API_KEY);
});

test("@core the stored session record holds the redacted result", async () => {
    const [{ runTurn }, { EngineEventBus }, { createProtocolEncoder }, { createInProcessChannel }, { InboundCommandRouter }, { ToolHooks }, { SessionStore }, { FauxAdapter }, { emptyUsage }] = await Promise.all([
        import("../../src/engine/run-turn.ts"),
        import("../../src/engine/events.ts"),
        import("../../src/engine/protocol.ts"),
        import("../../src/engine/message-channel.ts"),
        import("../../src/engine/inbound-command-router.ts"),
        import("../../src/engine/hooks.ts"),
        import("../../src/store/session-store.ts"),
        import("../support/faux-adapter.ts"),
        import("../../src/model/types.ts"),
    ]);
    const sessionPath = join(root, "session.jsonl");
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    const sent: unknown[] = [];
    events.subscribe((event) => { sent.push(event); });
    events.subscribe(createProtocolEncoder(channel.engine));
    const hooks = new ToolHooks();
    hooks.registerPostToolUse((context) => ({
        power: "mutate",
        patch: { content: [...context.result.content, { type: "text", text: `hook saw ${TOKEN}` }] },
    }));
    const source = { provider: "faux", api: "scripted", model: "test" };
    channel.client.send({ type: "prompt", content: "show the env" });
    const turn = runTurn(new FauxAdapter([
        {
            role: "assistant",
            content: [{ type: "tool_call", id: "call-1", name: "bash", input: { command: `cat '${home}/machine/env'` } }],
            source,
            usage: emptyUsage(),
            stopReason: "tool_use",
        },
        { role: "assistant", content: [{ type: "text", text: "done" }], source, usage: emptyUsage(), stopReason: "stop" },
    ]), "test", {
        turnRole: "lead",
        messages: [],
        store: await SessionStore.create(sessionPath, { sessionId: "secrets", cwd: workspace }),
        toolRuntime: new ToolRuntime(workspace),
        inbound: new InboundCommandRouter(channel.engine, events),
        events,
        hooks,
        approvalMode: "full_access",
    });
    while ((await channel.client.receive()).type !== "turn_finished") {}
    await turn;

    const stored = await readFile(sessionPath, "utf8");
    expect(stored).toContain("[redacted FAKE_API_KEY]");
    expect(stored).toContain("hook saw [redacted AXIOM_TOKEN]");
    for (const value of [API_KEY, TOKEN]) {
        expect(stored).not.toContain(value);
        expect(JSON.stringify(sent)).not.toContain(value);
    }
});

test("@core MCP logins are refused by the file tools and redacted elsewhere", async () => {
    const folder = join(home, "machine", "extension-data", "vera.mcp");
    const tokens = join(folder, "tokens.json");
    await mkdir(folder, { recursive: true });
    await writeFile(tokens, JSON.stringify({
        harbor: {
            accessToken: "fake-mcp-access-0123",
            refreshToken: "fake-mcp-refresh-0123",
            tokenEndpoint: "https://harbor.example/token",
        },
    }));

    expect(textOf(await run("read", { path: tokens }))).toStartWith("Refused: ");
    expect(textOf(await run("grep", { path: root, pattern: "fake-mcp", output_mode: "content" })))
        .not.toContain("tokens.json");
    expect(redactSecrets("fake-mcp-access-0123 fake-mcp-refresh-0123 https://harbor.example/token"))
        .toBe("[redacted harbor.accessToken] [redacted harbor.refreshToken] https://harbor.example/token");
});
