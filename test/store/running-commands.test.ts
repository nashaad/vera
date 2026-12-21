import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Inbox } from "../../src/store/inbox.ts";
import type { RunningCommand } from "../../src/store/running-commands.ts";
import type { ManagedProcessObservationStart } from "../../src/tools/process-runtime.ts";

const command: RunningCommand = {
    processId: "p-a-1",
    executorId: "host-one",
    sessionId: "session-one",
    pid: 4321,
    startedAt: "2026-12-20T10:00:00.000Z",
};

const observation: ManagedProcessObservationStart = {
    ownerId: "session-one",
    processId: "p-observed-1",
    extensionId: "vera.shell",
    description: "Watch the build",
    pid: 777,
    startedAt: "2026-12-20T09:00:00.000Z",
};

function scratch(): string {
    return mkdtempSync(join(tmpdir(), "vera-running-commands-"));
}

function withInbox<T>(path: string, use: (inbox: Inbox) => T): T {
    const inbox = Inbox.open(path);
    try {
        return use(inbox);
    } finally {
        inbox.close();
    }
}

test("adds, pages and removes running commands by executor", () => {
    const directory = scratch();
    try {
        withInbox(join(directory, "inbox.db"), (inbox) => {
            const store = inbox.runningCommands;
            store.add(command);
            store.add({ ...command, processId: "p-a-2", pid: 4322 });
            store.add({ ...command, processId: "p-b-1", executorId: "host-two" });

            expect(store.ofExecutor("host-one", "", 10).map((row) => row.processId)).toEqual(["p-a-1", "p-a-2"]);
            expect(store.ofExecutor("host-one", "p-a-1", 10).map((row) => row.processId)).toEqual(["p-a-2"]);
            expect(store.ofExecutor("host-one", "", 1).map((row) => row.processId)).toEqual(["p-a-1"]);
            expect(store.all("", 10).map((row) => row.processId)).toEqual(["p-a-1", "p-a-2", "p-b-1"]);

            store.remove("host-two", "p-a-1");
            expect(store.all("", 10)).toHaveLength(3);

            store.remove("host-one", "p-a-1");
            store.remove("host-one", "p-never-added");
            expect(store.all("", 10).map((row) => row.processId)).toEqual(["p-a-2", "p-b-1"]);
        });
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("accepts a repeated identical add and rejects a conflicting one", () => {
    const directory = scratch();
    try {
        withInbox(join(directory, "inbox.db"), (inbox) => {
            const store = inbox.runningCommands;
            store.add(command);
            store.add({ ...command });
            expect(store.all("", 10)).toHaveLength(1);

            expect(() => store.add({ ...command, pid: 9999 })).toThrow("conflicts");
            expect(() => store.add({ ...command, executorId: "host-two" })).toThrow("conflicts");
            expect(store.all("", 10)).toEqual([command]);
        });
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("rejects invalid running commands and bad page sizes", () => {
    const directory = scratch();
    try {
        withInbox(join(directory, "inbox.db"), (inbox) => {
            const store = inbox.runningCommands;
            expect(() => store.add({ ...command, processId: "" })).toThrow("Invalid running command");
            expect(() => store.add({ ...command, processId: "x".repeat(257) })).toThrow("Invalid running command");
            expect(() => store.add({ ...command, pid: 1 })).toThrow("Invalid running command");
            expect(() => store.add({ ...command, pid: 1.5 })).toThrow("Invalid running command");
            expect(() => store.add({ ...command, startedAt: "not a time" })).toThrow("Invalid running command");
            expect(() => store.add({ ...command, startedAt: `2026-12-20${" ".repeat(60)}` })).toThrow("Invalid running command");
            expect(() => store.all("", 0)).toThrow("between 1 and 100");
            expect(() => store.ofExecutor("host-one", "", 101)).toThrow("between 1 and 100");
            expect(store.all("", 10)).toEqual([]);
        });
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("@core running commands survive closing and reopening the database", () => {
    const directory = scratch();
    const path = join(directory, "inbox.db");
    try {
        withInbox(path, (inbox) => inbox.runningCommands.add(command));
        withInbox(path, (inbox) => {
            expect(inbox.runningCommands.ofExecutor("host-one", "", 10)).toEqual([command]);
        });
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("@core migrating a version 5 inbox keeps existing observations and adds the running commands table", () => {
    const directory = scratch();
    const path = join(directory, "inbox.db");
    try {
        withInbox(path, (inbox) => {
            inbox.processObservations.register("host-one", observation);
        });
        const older = new Database(path);
        older.exec("DROP TABLE running_commands; PRAGMA user_version = 5");
        older.close();

        withInbox(path, (inbox) => {
            expect(inbox.processObservations.get(observation.processId)?.description).toBe("Watch the build");
            inbox.runningCommands.add(command);
            expect(inbox.runningCommands.all("", 10)).toEqual([command]);
        });
        const upgraded = new Database(path, { readonly: true });
        const version = upgraded.query<{ user_version: number }, []>("PRAGMA user_version").get();
        upgraded.close();
        expect(version).toEqual({ user_version: 6 });
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});
