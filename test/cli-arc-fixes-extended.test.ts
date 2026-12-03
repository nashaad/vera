import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runArcCli } from "../clients/cli/arc.ts";
import { createArcHostClient } from "../src/host/arc-client.ts";
import { createHostArcOwner } from "../src/host/arc-lifecycle.ts";
import { openHostArcStore } from "../src/host/arc-store.ts";
import { startHostServer } from "../src/host/server.ts";

test("@core extended Arc CLI validates filters and kinds over a host socket", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vera-arc-fixes-"));
    const socketPath = join(directory, "host.sock");
    const owner = createHostArcOwner(join(directory, "arc.db"), Promise.resolve(true), (path) =>
        openHostArcStore(path, async () => ({ account: "local", place: "one" })));
    const server = await startHostServer({ socketPath, lockPath: join(directory, "host.lock"), capabilities: ["arc.v1"], arcOwner: owner });
    const client = createArcHostClient(socketPath);
    const run = async (...args: string[]) => {
        let out = "";
        let err = "";
        const code = await runArcCli(args, async () => client, { write: (text) => { out += text; } }, { write: (text) => { err += text; } });
        return { code, out, err };
    };
    const view = JSON.stringify({ layout: "list", groupBy: null, order: "recently_updated", properties: [] });
    try {
        for (const [args, message] of [
            [["event", "list", "--topic=sea", "--topic=land", "--json"], "--topic was given twice."],
            [["task", "dependency", "list", "x", "--exclude-archived="], "--exclude-archived does not take a value."],
            [["filter", "new", "Crow", "--name=Shoal"], "unknown flag: --name."],
            [["filter", "new", "Crow", "--name", "Shoal"], "unknown flag: --name."],
            [["filter", "new", "--name", "Crow", "--filter", "{}"], "unknown flag: --name."],
            [["filter", "new", "--name=Crow", "--", "--filter"], "unknown flag: --name."],
            [["filter", "new", "Crow", "Shoal"], "name was given twice."],
            [["task", "comment", "add", "x", "body", "--", "-x"], "Flags go before '--'."],
            [["task", "comment", "add", "x", "body", "extra"], "unexpected argument: extra."],
            [["event", "list", "extra"], "unexpected argument: extra."],
            [["task", "ready", "-x"], "unknown flag: -x."],
        ] as Array<[string[], string]>) {
            const result = await run(...args);
            expect(result.code).toBe(1);
            expect(result.err).toBe(`vera arc: ${message}\n`);
        }
        const listEpic = await run("todo", "list", "--epic", "1");
        const countEpic = await run("todo", "count", "--epic", "1", "--json");
        expect(listEpic.err).toBe("vera arc: Todos are outside projects and epics; project and epic filters do not apply.\n");
        expect(countEpic.err).toBe(listEpic.err);
        for (const flags of [["--project", "Voyage"], ["--clear-project"]]) {
            const result = await run("todo", "count", "--group-by", "status", ...flags);
            expect(result.code).toBe(1);
            expect(result.err).toContain("Todos are outside projects");
        }
        expect((await run("todo", "count", "--group-by", "status")).code).toBe(0);
        const epicName = "🦜".repeat(500);
        const epic = await run("epic", "new", epicName, "--project", "Personal", "--json");
        expect(epic.code).toBe(0);
        const epicKey = JSON.parse(epic.out).key as number;
        for (const args of [["epic", "new", `${epicName}🦜`, "--project", "Personal"], ["epic", "edit", String(epicKey), "--name", `${epicName}🦜`]]) {
            const rejected = await run(...args);
            expect(rejected.code).toBe(1);
            expect(rejected.err).toBe("vera arc: epic name exceeds 500 characters.\n");
        }
        expect((await client.getEpic(epicKey))?.name).toBe(epicName);
        const taskForReason = await client.createTask({ title: "Reason", status: "in_progress" });
        for (const action of ["fail", "block", "unblock"]) {
            const rejected = await run("task", action, taskForReason.shortId, "--reason", "é".repeat(32_769));
            expect(rejected.code).toBe(1);
            expect(rejected.err).toBe("vera arc: reason exceeds 65536 UTF-8 bytes.\n");
        }
        expect((await client.getTask(taskForReason.shortId))?.status).toBe("in_progress");
        expect((await run("filter", "new", "", "--filter", "{}", "--view", view)).err).toContain("Filter name is required");
        const create = async () => JSON.parse((await run("filter", "new", "Crow", "--filter", "{}", "--view", view, "--json")).out).id as number;
        const id = await create();
        const edited = await run("filter", "edit", String(id), "--name", "Shoal", "--filter", "{}", "--view", view, "--json");
        expect(edited.code).toBe(0);
        expect(JSON.parse(edited.out).name).toBe("Shoal");
        expect(await run("filter", "delete", String(id))).toEqual({ code: 0, out: `Deleted filter ${id}.\n`, err: "" });
        for (const action of ["show", "run", "edit", "delete"]) {
            const extra = action === "edit" ? ["--name", "Crow", "--filter", "{}", "--view", view] : [];
            const result = await run("filter", action, String(id), ...extra);
            expect(result.code).toBe(1);
            expect(result.err).toBe("vera arc: Filter not found.\n");
        }
        const jsonId = await create();
        expect((await run("filter", "delete", String(jsonId), "--json")).out).toBe("null\n");
        const task = JSON.parse((await run("task", "new", "Crow", "--json")).out).shortId as string;
        expect((await run("task", "comment", "add", task, "Chart", "--kind", "finding")).code).toBe(0);
        const invalidKind = await run("task", "comment", "list", task, "--kind", "bad");
        const invalidEntryKind = await run("task", "comment", "list", task, "--entry-kind", "bad");
        expect(invalidKind.code).toBe(1);
        expect(invalidEntryKind.err).toBe(invalidKind.err);
        expect(invalidKind.err).toContain("finding");
        expect(invalidKind.err).toContain("block");
        expect(JSON.parse((await run("task", "comment", "list", task, "--kind", "finding", "--json")).out).items).toHaveLength(1);
        const events = await run("event", "list", "--kind", "comment, publish", "--json");
        expect(events.code).toBe(0);
        expect(JSON.parse(events.out).items.some((item: { kind: string }) => item.kind === "comment")).toBe(true);
    } finally {
        await server.close();
        owner.close();
        await rm(directory, { recursive: true, force: true });
    }
});
