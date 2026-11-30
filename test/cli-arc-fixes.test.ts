import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "../clients/cli/main.ts";
import { encodeWaitCursor } from "../clients/cli/arc-wait-cursor.ts";
import { createArcHostClient, type ArcHostClient } from "../src/host/arc-client.ts";
import { createHostArcOwner } from "../src/host/arc-lifecycle.ts";
import { openHostArcStore } from "../src/host/arc-store.ts";
import { startHostServer } from "../src/host/server.ts";

async function withClient(run: (client: ArcHostClient) => Promise<void>, invalid = false): Promise<void> {
    const directory = await mkdtemp(join(tmpdir(), "vera-arc-cli-fixes-"));
    const path = join(directory, "arc.db");
    if (invalid) await writeFile(path, "");
    const owner = createHostArcOwner(path, Promise.resolve(true), (file) =>
        openHostArcStore(file, async () => ({ account: "crow", place: "ship" })));
    const socketPath = join(directory, "host.sock");
    const server = await startHostServer({ socketPath, lockPath: join(directory, "host.lock"), capabilities: ["arc.v1"], arcOwner: owner });
    try {
        await run(createArcHostClient(socketPath));
    } finally {
        await server.close();
        owner.close();
        await rm(directory, { recursive: true, force: true });
    }
}

async function invoke(client: ArcHostClient, args: string[]) {
    let stdout = "";
    let stderr = "";
    const code = await runCli(["arc", ...args], {
        stdout: { write(text) { stdout += text; } },
        stderr: { write(text) { stderr += text; } },
        dispatchToHostRelease: async () => undefined,
        arcClient: async () => client,
    });
    return { code, stdout, stderr };
}

test("@core Arc flags accept equals values and an end-of-flags separator", async () => {
    await withClient(async (client) => {
        for (const title of ["--after-dashes", "--help"]) {
            const created = await invoke(client, ["task", "new", "--json", "--", title]);
            expect(created.code).toBe(0);
            expect(JSON.parse(created.stdout).title).toBe(title);
        }
        for (const value of ["-h", "--help"]) {
            const help = await invoke(client, ["task", "new", "Crow", "--body", value]);
            expect(help.code).toBe(0);
            expect(help.stdout).toContain("docs/arc.md");
            const withValue = await invoke(client, ["task", "new", "Crow", `--body=${value}`, "--json"]);
            expect(withValue.code).toBe(0);
            expect(JSON.parse(withValue.stdout).body).toBe(value);
        }
        const created = await invoke(client, ["task", "new", "Crow", "--body=--oops", "--json"]);
        expect(created.code).toBe(0);
        const task = JSON.parse(created.stdout);
        expect(task.body).toBe("--oops");
        const empty = await invoke(client, ["task", "edit", task.shortId, "--body=", "--json"]);
        expect(JSON.parse(empty.stdout).body).toBe("");
        const missing = await invoke(client, ["task", "edit", task.shortId, "--body", "--oops"]);
        expect(missing.stderr).toBe("vera arc: --body needs a value. To pass text that starts with two dashes, write --body=--oops.\n");
        const long = await invoke(client, ["task", "edit", task.shortId, "--body", `--${"x".repeat(500)}\u001b`]);
        expect(long.stderr.length).toBeLessThan(200);
        expect(long.stderr).not.toContain("\u001b");
        for (const flags of [["--due-at", "tomorrow", "--clear-due-at"], ["--clear-due-at", "--due-at", "tomorrow"]]) {
            const conflict = await invoke(client, ["task", "edit", task.shortId, ...flags]);
            expect(conflict.stderr).toContain("--due-at and --clear-due-at cannot be used together");
        }
        const waitMissing = await invoke(client, ["wait", "--topic", "--oops"]);
        expect(waitMissing.stderr).toContain("write --topic=--oops");
        const tail = await client.getEventTail();
        await client.createTask({ title: "Shoal", topic: "--shoal" });
        const cursor = encodeWaitCursor({ account: "crow", place: "ship", sequence: tail.sequence });
        const waited = await invoke(client, ["wait", `--since=${cursor}`, "--topic=--shoal", "--timeout=2"]);
        expect(waited.code).toBe(0);
        expect(JSON.parse(waited.stdout).event.topic).toBe("--shoal");
    });
});

test("@core Arc accepts single-dash text in positional slots", async () => {
    await withClient(async (client) => {
        const task = await invoke(client, ["task", "new", "-5 degrees", "--json"]);
        expect(task.code).toBe(0);
        expect(task.stderr).toBe("");
        const createdTask = JSON.parse(task.stdout);
        expect(createdTask.title).toBe("-5 degrees");

        const todo = await invoke(client, ["todo", "new", "- buy milk", "--json"]);
        expect(todo.code).toBe(0);
        expect(todo.stderr).toBe("");
        expect(JSON.parse(todo.stdout).title).toBe("- buy milk");

        const comment = await invoke(client, ["task", "comment", "add", createdTask.shortId, "- note", "--json"]);
        expect(comment.code).toBe(0);
        expect(comment.stderr).toBe("");
        expect(JSON.parse(comment.stdout).body).toBe("- note");
    });
});

test("@core Arc bounds CLI-built diagnostic echoes by Unicode code points", async () => {
    await withClient(async (client) => {
        const text = `${"r".repeat(79)}🦜tail`;
        const clipped = `${"r".repeat(79)}🦜`;
        const flag = `--${"f".repeat(77)}🦜tail`;
        const clippedFlag = `--${"f".repeat(77)}🦜`;
        for (const noun of ["todo", "project", "epic"]) {
            const result = await invoke(client, [noun, "show", text]);
            expect(result.code).toBe(1);
            expect(result.stderr).toBe(`vera arc: ${noun} not found: ${clipped}.\n`);
        }
        const unexpected = await invoke(client, ["task", "list", text]);
        expect(unexpected.stderr).toBe(`vera arc: unexpected argument: ${clipped}.\n`);
        const unknown = await invoke(client, ["task", "list", flag]);
        expect(unknown.stderr).toBe(`vera arc: unknown flag: ${clippedFlag}.\n`);
        const unknownWithValue = await invoke(client, ["task", "list", `${flag}=value`]);
        expect(unknownWithValue.stderr).toBe(`vera arc: unknown flag: ${clippedFlag}.\n`);
        const missingValue = await invoke(client, ["task", "new", "--title", flag]);
        expect(missingValue.stderr).toBe(`vera arc: --title needs a value. To pass text that starts with two dashes, write --title=${clippedFlag}.\n`);
        const invalidDue = await invoke(client, ["task", "new", "Crow", `--due-at=${text}`]);
        expect(invalidDue.stderr).toBe(`vera arc: Invalid due date: ${clipped}.\n`);

        const created = await invoke(client, ["task", "new", text, "--json"]);
        expect(created.code).toBe(0);
        expect(JSON.parse(created.stdout).title).toBe(text);
        const hostError = `Project not found: ${text}`;
        const wrapped = { ...client, async getProject() { throw new Error(hostError); } };
        expect((await invoke(wrapped, ["project", "show", "missing"])).stderr).toBe(`vera arc: ${hostError}.\n`);
    });
});

test("@core Arc reports extra place arguments without changing valid place commands", async () => {
    await withClient(async (client) => {
        for (const [args, message] of [
            [["place", "extra"], "unexpected argument: extra."],
            [["place", "-x"], "unknown flag: -x."],
            [["place", "extra", "-x"], "unexpected argument: extra."],
            [["place", "--bogus"], "unknown flag: --bogus."],
            [["place", "--", "-x"], "Flags go before '--'."],
        ] as Array<[string[], string]>) {
            const result = await invoke(client, args);
            expect(result.code).toBe(1);
            expect(result.stderr).toBe(`vera arc: ${message}\n`);
        }
        expect((await invoke(client, ["place"])).code).toBe(0);
        const set = await invoke(client, ["place", "set", "shoal", "--json"]);
        expect(set.code).toBe(0);
        expect(JSON.parse(set.stdout).place).toBe("shoal");
    });
});

test("@core Arc task and todo due flags reject instants before year 0000", async () => {
    await withClient(async (client) => {
        for (const noun of ["task", "todo"]) {
            const created = await invoke(client, [noun, "new", "Crow", "--due-at=0000-01-01T00:00:00Z", "--json"]);
            expect(created.code).toBe(0);
            const item = JSON.parse(created.stdout);
            expect(item.dueAt).toBe("0000-01-01T00:00:00.000Z");
            const before = await invoke(client, [noun, "list", "--json"]);
            for (const [action, ref] of [["new", "Rejected"], ["edit", item.shortId]]) {
                const rejected = await invoke(client, [noun, action!, ref!, "--due-at=0000-01-01T00:00:00+01:00"]);
                expect(rejected.code).toBe(1);
                expect(rejected.stderr).toBe("vera arc: Due date precedes the year 0000 UTC limit.\n");
            }
            const after = await invoke(client, [noun, "show", item.shortId, "--json"]);
            expect(JSON.parse(after.stdout).dueAt).toBe(item.dueAt);
            const afterList = await invoke(client, [noun, "list", "--json"]);
            expect(JSON.parse(afterList.stdout)).toEqual(JSON.parse(before.stdout));
        }
    });
});

test("@core Arc parser reports repeated flags and positional errors", async () => {
    await withClient(async (client) => {
        const cases: Array<[string[], string]> = [
            [["task", "new", "Crow", "--due-at=tomorrow", "--due-at=today", "--json"], "--due-at was given twice."],
            [["task", "new", "Crow", "--clear-due-at", "--clear-due-at"], "--clear-due-at was given twice."],
            [["project", "new", "Crow", "--name=Island"], "name was given twice."],
            [["task", "new", "Crow", "Shoal"], "title was given twice."],
            [["task", "new", "--", "-Crow", "Shoal"], "title was given twice."],
            [["task", "list", "extra"], "unexpected argument: extra."],
            [["task", "show", "ship-1", "extra"], "unexpected argument: extra."],
            [["status", "extra"], "unexpected argument: extra."],
            [["task", "list", "-x"], "unknown flag: -x."],
            [["task", "list", "--bogus=value"], "unknown flag: --bogus."],
            [["task", "list", "--bogus="], "unknown flag: --bogus."],
            [["event", "list", "--bogus=value"], "unknown flag: --bogus."],
            [["wait", "--bogus=value"], "unknown flag: --bogus."],
            [["task", "show", "ship-1", "-x"], "unknown flag: -x."],
            [["task", "show", "--", "-x", "extra"], "unexpected argument: extra."],
            [["task", "show", "--", "-x", "-y"], "Flags go before '--'."],
            [["place", "--", "-x"], "Flags go before '--'."],
            [["unknown", "list", "extra"], "invalid command."],
            [["task", "unknown", "extra"], "invalid command."],
            [["task", "comment", "unknown", "extra"], "invalid command."],
            [["task", "list", "--json", "--json"], "--json was given twice."],
            [["task", "list", "--include-archived="], "--include-archived does not take a value."],
            [["task", "edit", "x", "--clear-due-at=1"], "--clear-due-at does not take a value."],
            [["task", "new", "--", "Crow", "--body"], "Flags go before '--'."],
            [["task", "new", "--title=Crow", "--", "--body"], "Flags go before '--'."],
            [["project", "new", "--name=Crow", "--", "--brief"], "Flags go before '--'."],
            [["todo", "count", "--epic", "1"], "Todos are outside projects and epics; project and epic filters do not apply."],
            [["task", "list", "--bad\u200b"], "unknown flag: --bad\u200b."],
            [["task", "list", "--bad\\u200b"], "unknown flag: --bad\\u200b."],
            [["task", "list", "--bad\u202e"], "unknown flag: --bad\\u202e."],
        ];
        for (const [args, message] of cases) {
            const result = await invoke(client, args);
            expect(result.code).toBe(1);
            expect(result.stderr).toBe(`vera arc: ${message}\n`);
        }
        const longValue = "x".repeat(120);
        const argument = await invoke(client, ["task", "list", longValue]);
        const flag = await invoke(client, ["task", "list", `--${longValue}`]);
        expect(argument.stderr).toBe(`vera arc: unexpected argument: ${"x".repeat(80)}.\n`);
        expect(flag.stderr).toBe(`vera arc: unknown flag: --${"x".repeat(78)}.\n`);
    });
});

test("@core Arc refuses a value and clear flag in either order", async () => {
    await withClient(async (client) => {
        const cases: Array<[string[], string, string]> = [
            [["task", "edit", "ship-1"], "due-at", "tomorrow"],
            [["task", "edit", "ship-1"], "project", "Voyage"],
            [["task", "edit", "ship-1"], "epic", "1"],
            [["task", "edit", "ship-1"], "parent", "ship-2"],
            [["task", "edit", "ship-1"], "assignee", "Crow"],
            [["task", "edit", "ship-1"], "created-session", "session"],
            [["project", "edit", "Voyage"], "target-date", "2026-12-01"],
            [["epic", "edit", "1"], "target-date", "2026-12-01"],
            [["todo", "new", "Crow"], "assignee", "Crow"],
            [["task", "list"], "project", "Voyage"],
            [["task", "list"], "epic", "1"],
            [["task", "list"], "parent", "ship-2"],
            [["task", "list"], "assignee", "Crow"],
            [["task", "count"], "epic", "1"],
            [["todo", "count"], "project", "Voyage"],
        ];
        for (const [command, field, value] of cases) {
            for (const flags of [[`--${field}=${value}`, `--clear-${field}`], [`--clear-${field}`, `--${field}=${value}`]]) {
                const result = await invoke(client, [...command, ...flags]);
                expect(result.code).toBe(1);
                expect(result.stderr).toBe(`vera arc: --${field} and --clear-${field} cannot be used together.\n`);
            }
            for (const flag of [`--${field}=${value}`, `--clear-${field}`]) {
                const result = await invoke(client, [...command, flag, flag]);
                expect(result.code).toBe(1);
                expect(result.stderr).toBe(`vera arc: ${flag.split("=")[0]} was given twice.\n`);
            }
        }
    });
});

test("@core task show and lifecycle commands share the missing-record diagnostic", async () => {
    await withClient(async (client) => {
        const missing = "ship-98765";
        for (const action of ["show", "edit", "archive", "publish", "start", "review", "done", "fail", "release", "block", "unblock", "breakdown"]) {
            const result = await invoke(client, ["task", action, missing]);
            expect(result.code).toBe(1);
            expect(result.stderr).toBe("vera arc: Record not found. Check the ID or alias, or list records and retry.\n");
        }
        expect((await invoke(client, ["todo", "show", missing])).stderr).toBe(`vera arc: todo not found: ${missing}.\n`);
        const existing = await client.createTask({ title: "Chart" });
        const missingProject = await invoke(client, ["task", "edit", existing.shortId, "--project=Missing"]);
        expect(missingProject.stderr).toContain("Record not found");
    });
});

test("@core Arc plain output escapes controls and preserves multiline details", async () => {
    await withClient(async (client) => {
        const title = "Crow\nfalse row\t\u001b[31m\u007f\u0085";
        const body = "First line\nSecond\tcolumn\u001b[0m\u0085";
        const task = await client.createTask({ title, body });
        const list = await invoke(client, ["task", "list"]);
        expect(list.code).toBe(0);
        expect(list.stdout.trimEnd().split("\n")).toHaveLength(1);
        expect(list.stdout).toContain("Crow\\nfalse row\\t\\x1b[31m\\x7f\\x85");
        const shown = await invoke(client, ["task", "show", task.shortId]);
        expect(shown.stdout).toContain("body: First line\nSecond\tcolumn\\x1b[0m\\x85\n");
        expect(shown.stdout).not.toContain("[object Object]");
        const json = await invoke(client, ["task", "show", task.shortId, "--json"]);
        expect(JSON.parse(json.stdout).title).toBe(title);
        expect(JSON.parse(json.stdout).body).toBe(body);
        const project = await client.createProject({ name: "Island\n\u001b", brief: body });
        const projectList = await invoke(client, ["project", "list"]);
        expect(projectList.stdout).toContain("Island\\n\\x1b");
        const projectShow = await invoke(client, ["project", "show", project.name]);
        expect(projectShow.stdout).toContain("brief: First line\nSecond\tcolumn\\x1b[0m\\x85\n");
        const comment = await invoke(client, ["task", "comment", "add", task.shortId, body]);
        expect(comment.stdout).toContain("body: First line\nSecond\tcolumn\\x1b[0m\\x85\n");
        const comments = await invoke(client, ["task", "comment", "list", task.shortId]);
        expect(comments.stdout.trimEnd().split("\n")).toHaveLength(1);
        expect(comments.stdout).toContain("\\x85");
        const invalid = await invoke(client, ["task", "show", "missing\u001b[31m"]);
        expect(invalid.stderr).not.toContain("\u001b");
    });
});

test("@core Arc reports a foreign store consistently without leaking its reason to commands", async () => {
    await withClient(async (client) => {
        const status = await invoke(client, ["status"]);
        expect(status.stdout).toContain("Arc store is unavailable. arc.db is not an Arc store.");
        for (const args of [["place"], ["wait", "--timeout=1"], ["task", "list"]]) {
            const result = await invoke(client, args);
            expect(result.code).toBe(1);
            expect(result.stderr).toContain("Arc store is unavailable.");
            expect(result.stderr).not.toContain("arc.db is not an Arc store");
        }
    }, true);
});

test("@core todo due ordering works and project filters are refused", async () => {
    await withClient(async (client) => {
        await client.createTodo({ title: "Later", dueAt: "2026-12-02T00:00:00.000Z" });
        await client.createTodo({ title: "Sooner", dueAt: "2026-12-01T00:00:00.000Z" });
        const sorted = await invoke(client, ["todo", "list", "--order=due", "--json"]);
        expect(JSON.parse(sorted.stdout).items.map((item: { title: string }) => item.title)).toEqual(["Sooner", "Later"]);
        for (const action of ["list", "count"]) {
            for (const flags of [["--project", "Personal"], ["--clear-project"], ["--epic", "1"], ["--clear-epic"]]) {
                for (const group of action === "count" ? [[], ["--group-by", "status"]] : [[]]) {
                    const rejected = await invoke(client, ["todo", action, ...group, ...flags]);
                    expect(rejected.code).toBe(1);
                    expect(rejected.stderr).toBe("vera arc: Todos are outside projects and epics; project and epic filters do not apply.\n");
                }
            }
        }
    });
});
