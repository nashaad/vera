import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runArcCli } from "../clients/cli/arc.ts";
import { createArcHostClient } from "../src/host/arc-client.ts";
import { createHostArcOwner } from "../src/host/arc-lifecycle.ts";
import { openHostArcStore } from "../src/host/arc-store.ts";
import { startHostServer } from "../src/host/server.ts";

test("@core arc commands use an in-process host socket", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vera-arc-cli-"));
    const socketPath = join(directory, "host.sock");
    const owner = createHostArcOwner(join(directory, "arc.db"), Promise.resolve(true), (path) =>
        openHostArcStore(path, async () => ({ account: "local", place: "one" })));
    const server = await startHostServer({ socketPath, lockPath: join(directory, "host.lock"), capabilities: ["arc.v1"], arcOwner: owner });
    const run = async (...args: string[]) => {
        let out = "";
        let err = "";
        const code = await runArcCli([...args, "--json"], async () => createArcHostClient(socketPath), { write: (text) => { out += text; } }, { write: (text) => { err += text; } });
        return { code, out, err };
    };
    try {
        const created = await run("task", "new", "Crow", "--body", "first");
        expect(created.code).toBe(0);
        const ref = JSON.parse(created.out).shortId as string;
        expect((await run("task", "publish", ref)).code).toBe(0);
        expect((await run("task", "start", ref)).code).toBe(0);
        expect((await run("task", "done", ref)).code).toBe(0);
        expect((await run("task", "comment", "add", ref, "Found the chart", "--kind", "finding")).code).toBe(0);
        expect(JSON.parse((await run("task", "comment", "list", ref)).out).items).toHaveLength(1);
        expect((await run("task", "edit", ref, "--body", "second", "--base-version", "1")).code).toBe(0);
        expect((await run("task", "edit", ref, "--body", "lost", "--base-version", "1")).code).toBe(1);
        expect((await run("task", "history", "restore", ref, "1")).code).toBe(0);
        expect(JSON.parse((await run("task", "show", ref)).out).body).toBe("first");
        expect(JSON.parse((await run("event", "list", "--limit", "2")).out).items).toHaveLength(2);
    } finally {
        await server.close();
        owner.close();
        await rm(directory, { recursive: true, force: true });
    }
});

test("@core arc dependencies, filters and counts use the host socket", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vera-arc-cli-"));
    const socketPath = join(directory, "host.sock");
    const owner = createHostArcOwner(join(directory, "arc.db"), Promise.resolve(true), (path) =>
        openHostArcStore(path, async () => ({ account: "local", place: "one" })));
    const server = await startHostServer({ socketPath, lockPath: join(directory, "host.lock"), capabilities: ["arc.v1"], arcOwner: owner });
    const client = createArcHostClient(socketPath);
    const run = async (...args: string[]) => {
        let out = "";
        let err = "";
        const code = await runArcCli([...args, "--json"], async () => client, { write: (text) => { out += text; } }, { write: (text) => { err += text; } });
        return { code, out, err };
    };
    try {
        expect((await run("project", "new", "Voyage")).code).toBe(0);
        const blocker = JSON.parse((await run("task", "new", "Tides", "--project", "Voyage")).out).shortId as string;
        const task = JSON.parse((await run("task", "new", "Sail", "--project", "Voyage")).out).shortId as string;
        expect((await run("task", "publish", blocker)).code).toBe(0);
        expect((await run("task", "publish", task)).code).toBe(0);
        expect((await run("task", "dependency", "add", task, blocker)).code).toBe(0);
        expect(JSON.parse((await run("task", "dependency", "list", task)).out).items[0].shortId).toBe(blocker);
        expect(JSON.parse((await run("task", "dependent", "list", blocker)).out).items[0].shortId).toBe(task);
        expect((await run("task", "start", task)).code).toBe(1);
        expect((await run("task", "start", blocker)).code).toBe(0);
        expect((await run("task", "done", blocker)).code).toBe(0);
        expect((await run("task", "start", task)).code).toBe(0);
        expect((await run("task", "block", task, "--reason", "weather")).code).toBe(0);
        expect((await run("task", "unblock", task, "--reason", "clear")).code).toBe(0);
        expect((await run("task", "dependency", "remove", task, blocker)).code).toBe(0);
        expect(JSON.parse((await run("task", "dependency", "list", task)).out).items).toHaveLength(0);

        await client.recordSession(task, "session-1");
        expect(JSON.parse((await run("task", "sessions", task)).out).items[0].sessionId).toBe("session-1");
        expect((await run("task", "comment", "add", task, "Log closed", "--entry-kind", "close")).code).toBe(0);
        expect(JSON.parse((await run("task", "comment", "list", task, "--entry-kind", "close")).out).items).toHaveLength(1);
        expect((await run("task", "comment", "add", task, "Invalid", "--entry-kind", "close", "--kind", "finding")).code).toBe(1);

        const view = JSON.stringify({ layout: "list", groupBy: null, order: "recently_updated", properties: [] });
        const created = await run("filter", "new", "Ready", "--filter", JSON.stringify({ status: "ready" }), "--view", view);
        expect(created.code).toBe(0);
        const id = String(JSON.parse(created.out).id);
        expect(JSON.parse((await run("filter", "list")).out).items).toHaveLength(1);
        expect(JSON.parse((await run("filter", "show", id)).out).name).toBe("Ready");
        expect(JSON.parse((await run("filter", "run", id)).out).items[0].shortId).toBe(task);
        expect((await run("filter", "edit", id, "--name", "Done", "--filter", JSON.stringify({ status: "done" }), "--view", view)).code).toBe(0);
        expect(JSON.parse((await run("filter", "run", id)).out).items[0].shortId).toBe(blocker);
        expect((await run("filter", "delete", id)).code).toBe(0);
        expect((await run("filter", "show", id)).code).toBe(1);

        expect(JSON.parse((await run("task", "count", "--group-by", "status")).out).groups.length).toBeGreaterThan(0);
        expect(JSON.parse((await run("task", "count", "--group-by", "priority")).out).groups.length).toBeGreaterThan(0);
        expect((await run("todo", "count", "--group-by", "priority")).code).toBe(1);
        expect((await run("todo", "new", "Maps")).code).toBe(0);
        expect(JSON.parse((await run("todo", "count", "--group-by", "place")).out).groups.length).toBeGreaterThan(0);
        expect(JSON.parse((await run("project", "progress", "Voyage")).out)[0]).toMatchObject({ total: 2, done: 1 });
        const events = JSON.parse((await run("event", "list", "--task", task, "--kind", "comment,close")).out);
        expect(events.items.some((event: { kind: string }) => event.kind === "close")).toBe(true);
    } finally {
        await server.close();
        owner.close();
        await rm(directory, { recursive: true, force: true });
    }
});

test("@core plain Arc output preserves joiners and backslashes while escaping separators and directions", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vera-arc-cli-"));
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
    const codes = [...Array.from({ length: 7 }, (_, index) => 0x2028 + index),
        ...Array.from({ length: 4 }, (_, index) => 0x2066 + index)];
    const hidden = String.fromCodePoint(...codes);
    const escaped = codes.map((code) => `\\u${code.toString(16).padStart(4, "0")}`).join("");
    const preserved = String.fromCodePoint(...Array.from({ length: 5 }, (_, index) => 0x200b + index),
        ...Array.from({ length: 6 }, (_, index) => 0x2060 + index),
        ...Array.from({ length: 6 }, (_, index) => 0x206a + index), 0xfeff);
    const family = "👨‍👩‍👧‍👦";
    const path = "C:\\Pirates\\chart.txt";
    const title = `Crow ${family} ${path} ${hidden}`;
    const body = `Below\n\t${hidden}${preserved} ${path} \\u200b`;
    try {
        const created = await run("task", "new", title, "--body", body, "--json");
        expect(created.code).toBe(0);
        expect(JSON.parse(created.out).title).toBe(title);
        const list = await run("task", "list");
        expect(list.code).toBe(0);
        expect(list.out).toBe(`one-1\tdraft\tCrow ${family} ${path} ${escaped}\tp0\n`);
        const show = await run("task", "show", "one-1");
        expect(show.code).toBe(0);
        expect(show.out).toContain(`title: Crow ${family} ${path} ${escaped}\n`);
        expect(show.out).toContain(`body: Below\n\t${escaped}${preserved} ${path} \\u200b\n`);
        const json = await run("task", "show", "one-1", "--json");
        expect(JSON.parse(json.out)).toMatchObject({ title, body });
        expect((await run("task", "edit", "one-1", "--title", `Crow ${family} ${path}`)).code).toBe(0);

        const commentText = `Family ${family} ${path}`;
        expect((await run("task", "comment", "add", "one-1", commentText)).code).toBe(0);
        const events = JSON.parse((await run("event", "list", "--kind", "comment", "--json")).out).items;
        expect(events).toHaveLength(1);
        expect(events[0].payload.excerpt).toBe(commentText);
        const plainEvent = await run("event", "list", "--kind", "comment");
        expect(plainEvent.code).toBe(0);
        expect(plainEvent.out).toBe(`${JSON.stringify(events[0])}\n`);
        expect(JSON.parse(plainEvent.out).payload.excerpt).toBe(commentText);

        const commentBody = `Signals ${hidden}${preserved} ${path}`;
        const comment = await run("task", "comment", "add", "one-1", commentBody);
        expect(comment.code).toBe(0);
        expect(comment.out).toContain(`body: Signals ${escaped}${preserved} ${path}\n`);
        const comments = await run("task", "comment", "list", "one-1");
        expect(comments.code).toBe(0);
        expect(comments.out).toContain(escaped);
        const commentLines = comments.out.trimEnd().split("\n").map((line) => JSON.parse(line));
        expect(commentLines.map((entry) => entry.body)).toEqual([commentText, commentBody]);

        const view = JSON.stringify({ layout: "list", groupBy: null, order: "recently_updated", properties: [] });
        const filterName = `Chart ${path}`;
        expect((await run("filter", "new", filterName, "--filter", "{}", "--view", view)).code).toBe(0);
        const filters = JSON.parse((await run("filter", "list", "--json")).out).items;
        expect(filters).toHaveLength(1);
        expect(filters[0].name).toBe(filterName);
        const plainFilters = await run("filter", "list");
        expect(plainFilters.out).toBe(`${JSON.stringify(filters[0])}\n`);
        expect(JSON.parse(plainFilters.out).name).toBe(filterName);

        const project = `Voyage ${path}`;
        expect((await run("project", "new", project)).code).toBe(0);
        expect((await run("task", "edit", "one-1", "--project", project)).code).toBe(0);
        const groups = JSON.parse((await run("task", "count", "--group-by", "project", "--json")).out).groups;
        expect(groups).toHaveLength(1);
        expect(groups[0].label).toBe(project);
        const plainGroups = await run("task", "count", "--group-by", "project");
        expect(plainGroups.out).toBe(`${JSON.stringify(groups[0])}\n`);
        expect(JSON.parse(plainGroups.out).label).toBe(project);
    } finally {
        await server.close();
        owner.close();
        await rm(directory, { recursive: true, force: true });
    }
});
