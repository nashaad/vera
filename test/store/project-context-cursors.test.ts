import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    PROJECT_CONTEXT_CURSOR_ENTRIES,
    ProjectContextCursorStore,
    type ProjectContextCursorFile,
} from "../../src/store/project-context-cursors.ts";

test("@core project context cursors survive a reopen and replace files atomically", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-cursors-"));
    const directory = join(root, "project-context");
    const store = new ProjectContextCursorStore(directory);
    await store.update("coordinator", "project-1", "thread-1", {
        messageId: "message-1",
        timestamp: "2026-01-01T00:00:01.000Z",
        reportAt: 1_765_000_000_000,
    });
    await store.update("coordinator", "project-1", "thread-2", {
        messageId: "message-2",
        timestamp: "2026-01-01T00:00:02.000Z",
    });

    const reopened = new ProjectContextCursorStore(directory);
    const file = await reopened.read("coordinator");
    expect(file.projects["project-1"]?.["thread-1"]?.messageId).toBe("message-1");
    expect(file.projects["project-1"]?.["thread-1"]?.reportAt).toBe(1_765_000_000_000);
    expect(file.projects["project-1"]?.["thread-2"]?.timestamp).toBe("2026-01-01T00:00:02.000Z");
    expect((await readdir(directory)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    expect((await stat(join(directory, "coordinator.json"))).mode & 0o777).toBe(0o600);
    expect((await stat(directory)).mode & 0o777).toBe(0o700);

    await reopened.remove("coordinator");
    expect(await reopened.read("coordinator")).toEqual({ version: 1, projects: {} });
});

test("a corrupt cursor file is treated as first sight and logs one warning", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-cursors-"));
    const directory = join(root, "project-context");
    const warnings: string[] = [];
    const store = new ProjectContextCursorStore(directory, (message) => warnings.push(message));
    await store.update("coordinator", "project-1", "thread-1", {
        messageId: "message-1",
        timestamp: "2026-01-01T00:00:01.000Z",
    });
    await writeFile(join(directory, "coordinator.json"), "{ not json");
    expect(await store.read("coordinator")).toEqual({ version: 1, projects: {} });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("corrupt");
});

test("a cursor report time must be a number", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-cursors-"));
    const directory = join(root, "project-context");
    const warnings: string[] = [];
    const store = new ProjectContextCursorStore(directory, (message) => warnings.push(message));
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "coordinator.json"), JSON.stringify({
        version: 1,
        projects: {
            "project-1": {
                "thread-1": {
                    messageId: "message-1",
                    timestamp: "2026-01-01T00:00:01.000Z",
                    updatedAt: 1,
                    reportAt: "now",
                },
            },
        },
    }));
    expect(await store.read("coordinator")).toEqual({ version: 1, projects: {} });
    expect(warnings).toHaveLength(1);
});

test("a cursor file that cannot be read rejects", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-cursors-"));
    const directory = join(root, "project-context");
    const store = new ProjectContextCursorStore(directory);
    await mkdir(join(directory, "coordinator.json"), { recursive: true });
    await expect(store.read("coordinator")).rejects.toMatchObject({ code: "EISDIR" });
});

test("a project seed marker survives later cursor writes", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-cursors-"));
    const store = new ProjectContextCursorStore(join(root, "project-context"));
    await store.seed("coordinator", "project-1", []);
    expect((await store.read("coordinator")).seeded).toEqual(["project-1"]);
    await store.update("coordinator", "project-1", "thread-1", {
        messageId: "message-1",
        timestamp: "2026-01-01T00:00:01.000Z",
    });
    const file = await store.read("coordinator");
    expect(file.seeded).toEqual(["project-1"]);
    expect(file.projects["project-1"]?.["thread-1"]?.messageId).toBe("message-1");
});

test("@core project context cursor files keep the newest 200 entries", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-cursors-"));
    const directory = join(root, "project-context");
    const store = new ProjectContextCursorStore(directory);
    const projects: Record<string, Record<string, {
        messageId: string;
        timestamp: string;
        updatedAt: number;
    }>> = { "project-1": {} };
    for (let index = 0; index < PROJECT_CONTEXT_CURSOR_ENTRIES + 10; index += 1) {
        projects["project-1"]![`thread-${index}`] = {
            messageId: `message-${index}`,
            timestamp: "2026-01-01T00:00:00.000Z",
            updatedAt: index,
        };
    }
    const file: ProjectContextCursorFile = { version: 1, projects };
    await store.write("coordinator", file);
    const written = await store.read("coordinator");
    const threads = written.projects["project-1"]!;
    expect(Object.keys(threads)).toHaveLength(PROJECT_CONTEXT_CURSOR_ENTRIES);
    expect(threads["thread-0"]).toBeUndefined();
    expect(threads[`thread-${PROJECT_CONTEXT_CURSOR_ENTRIES + 9}`]).toBeDefined();
});

test("project context cursor files stay under 32 KiB", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-cursors-"));
    const store = new ProjectContextCursorStore(join(root, "project-context"));
    const threads: Record<string, {
        messageId: string;
        timestamp: string;
        updatedAt: number;
    }> = {};
    for (let index = 0; index < 80; index += 1) {
        threads[`thread-${index}-${"x".repeat(400)}`] = {
            messageId: "m".repeat(300),
            timestamp: "2026-01-01T00:00:00.000Z",
            updatedAt: index,
        };
    }
    await store.write("coordinator", { version: 1, projects: { "project-1": threads } });
    const path = join(root, "project-context", "coordinator.json");
    expect((await stat(path)).size).toBeLessThanOrEqual(32 * 1024);
    const written = await store.read("coordinator");
    expect(Object.keys(written.projects["project-1"] ?? {}).length).toBeLessThan(80);
});
