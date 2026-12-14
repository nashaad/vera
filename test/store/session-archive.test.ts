import { afterAll, expect, test } from "bun:test";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SessionStore, readSessionIndexMetadata } from "../../src/store/session-store.ts";
import { sessionMetadataPath, sessionNamePath, sessionProjectRolePath, writeSessionArchived } from "../../src/store/session-metadata.ts";
import { createSessionBranch } from "../../src/store/session-branch.ts";
import { trashSessionArtifacts } from "../../src/host/session-trash.ts";
import { rewriteSessionCwd } from "../../src/store/session-cwd.ts";

const directories: string[] = [];

afterAll(async () => {
    await Promise.all(directories.map((directory) => rm(directory, { recursive: true, force: true })));
});

test("session archive state persists across later appends and store reopen", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vera-session-archive-"));
    directories.push(directory);
    const path = join(directory, "session.jsonl");
    const store = await SessionStore.create(path, { sessionId: "session-1", cwd: directory });

    expect(store.archived()).toBe(false);
    await store.setArchived(true);
    await store.appendName("Still the same session");
    expect(store.archived()).toBe(true);

    const reopened = await SessionStore.open(path);
    expect(reopened.archived()).toBe(true);
    await reopened.setArchived(false);
    expect((await SessionStore.open(path)).archived()).toBe(false);
});

test("sessions without metadata remain unarchived", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vera-session-unarchived-"));
    directories.push(directory);
    const path = join(directory, "session.jsonl");
    await SessionStore.create(path, { sessionId: "legacy-session", cwd: directory });
    expect((await SessionStore.open(path)).archived()).toBe(false);
});

test("archive metadata is bounded and strictly parsed", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vera-archive-metadata-"));
    directories.push(directory);
    const path = join(directory, "session.jsonl");
    const store = await SessionStore.create(path, { sessionId: "strict", cwd: directory });
    await store.setArchived(true);
    expect((await readSessionIndexMetadata(path)).archived).toBe(true);
    expect(await readFile(path, "utf8")).not.toContain("session_archived");
    for (const value of ['{"archived":"true"}', '{"name":false}', "null", "[]", '"name"', " ".repeat(2_049)]) {
        await writeFile(sessionMetadataPath(path), value);
        await expect(readSessionIndexMetadata(path)).rejects.toThrow("Invalid session metadata");
        await expect(SessionStore.open(path)).rejects.toThrow("Invalid session metadata");
    }
    await writeFile(sessionMetadataPath(path), '{"archived":true,"name":null}');
    await expect(readSessionIndexMetadata(path)).rejects.toThrow("Invalid session metadata");
    await writeFile(sessionMetadataPath(path), '{"extra":1}');
    await expect(readSessionIndexMetadata(path)).rejects.toThrow("Invalid session metadata");
});

test("@core session metadata accepts a fully escaped 200-byte name", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vera-archive-name-"));
    directories.push(directory);
    const path = join(directory, "session.jsonl");
    const store = await SessionStore.create(path, { sessionId: "escaped", cwd: directory });
    const name = `a${"\u0001".repeat(198)}z`;
    await store.appendName(name);
    await store.setArchived(true);
    expect((await readSessionIndexMetadata(path)).title).toBe(name);
    expect((await SessionStore.open(path)).name()).toBe(name);
});

test("archiving rewrites a corrupt or newer sidecar to the one-key shape", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vera-archive-tolerant-"));
    directories.push(directory);
    const path = join(directory, "session.jsonl");
    const store = await SessionStore.create(path, { sessionId: "tolerant", cwd: directory });
    await store.materialize();
    const sidecar = async () => JSON.parse(await readFile(sessionMetadataPath(path), "utf8"));

    await writeFile(sessionMetadataPath(path), "{not json");
    await writeSessionArchived(path, true);
    expect(await sidecar()).toEqual({ archived: true });
    expect((await SessionStore.open(path)).archived()).toBe(true);

    await writeFile(sessionMetadataPath(path), JSON.stringify({
        archived: false,
        projectRole: "thread",
        future: { shape: 1 },
    }));
    await writeSessionArchived(path, true);
    expect(await sidecar()).toEqual({ archived: true });

    await writeFile(sessionMetadataPath(path), JSON.stringify({
        archived: false,
        projectRole: "future-role",
    }));
    await writeSessionArchived(path, false);
    expect(await sidecar()).toEqual({ archived: false });

    await writeFile(sessionMetadataPath(path), " ".repeat(257));
    await writeSessionArchived(path, true);
    expect(await sidecar()).toEqual({ archived: true });
});

test("a migrated role never reaches the sidecar and survives a restart", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vera-project-role-"));
    directories.push(directory);
    const path = join(directory, "session.jsonl");
    const store = await SessionStore.create(path, { sessionId: "migrated", cwd: directory });
    await store.materialize();
    await store.setProjectRole("coordinator");

    // Older builds throw on any sidecar that is not exactly one `archived` key.
    const oldSidecarReader = async (): Promise<boolean> => {
        const text = await readFile(sessionMetadataPath(path), "utf8").catch(() => undefined);
        if (text === undefined) return false;
        const value: unknown = JSON.parse(text);
        if (typeof value !== "object" || value === null || Array.isArray(value)
            || typeof Reflect.get(value, "archived") !== "boolean"
            || Object.keys(value).length !== 1) {
            throw new Error("Invalid session metadata");
        }
        return Reflect.get(value, "archived") as boolean;
    };
    // A migrated role leaves no sidecar behind at all.
    expect(await oldSidecarReader()).toBe(false);

    const reopened = await SessionStore.open(path);
    expect(reopened.projectRole()).toBe("coordinator");
    await reopened.setArchived(true);
    expect(await oldSidecarReader()).toBe(true);
    expect(await SessionStore.open(path).then((store) => store.projectRole())).toBe("coordinator");

    await reopened.setProjectRole(null);
    expect(await SessionStore.open(path).then((store) => store.projectRole())).toBeNull();

    const bundle = join(directory, "trash-copy");
    await reopened.setProjectRole("coordinator");
    await trashSessionArtifacts({ sessionPath: path, attachmentsPath: `${path}.attachments`, filesPath: join(directory, "files") }, {
        moveToTrash: async ([staged]) => { await cp(staged!, bundle, { recursive: true }); },
    });
    expect(await readFile(sessionProjectRolePath(path), "utf8").catch(() => undefined)).toBeUndefined();
    expect(await readFile(path, "utf8").catch(() => undefined)).toBeUndefined();
    await cp(join(bundle, "session.jsonl"), path);
    await cp(join(bundle, "session.jsonl.metadata.json"), sessionMetadataPath(path));
    await cp(join(bundle, "session.jsonl.project-role.json"), sessionProjectRolePath(path));
    expect(await SessionStore.open(path).then((restored) => restored.projectRole())).toBe("coordinator");
});

test("clone starts unarchived and trash bundles and restores metadata", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vera-archive-lifecycle-"));
    directories.push(directory);
    const path = join(directory, "session.jsonl");
    const store = await SessionStore.create(path, { sessionId: "original", cwd: directory });
    await store.appendMessage({ role: "user", content: [{ type: "text", text: "First map" }] });
    await store.appendName("Crow's map");
    await store.setArchived(true);
    const clone = await createSessionBranch({ source: store, destinationPath: join(directory, "clone.jsonl"), sessionId: "clone", position: "at" });
    expect(clone.store.archived()).toBe(false);
    expect(clone.store.name()).toBeUndefined();
    expect((await readSessionIndexMetadata(clone.store.path)).title).toBe("First map");
    expect((await SessionStore.open(clone.store.path)).archived()).toBe(false);
    const bundle = join(directory, "trash-copy");
    await trashSessionArtifacts({ sessionPath: path, attachmentsPath: `${path}.attachments`, filesPath: join(directory, "files") }, {
        moveToTrash: async ([staged]) => { await cp(staged!, bundle, { recursive: true }); },
    });
    expect(JSON.parse(await readFile(join(bundle, "session.jsonl.metadata.json"), "utf8"))).toEqual({ archived: true });
    expect(JSON.parse(await readFile(join(bundle, "session.jsonl.name.json"), "utf8"))).toEqual({ name: "Crow's map" });
    await cp(join(bundle, "session.jsonl"), path);
    await cp(join(bundle, "session.jsonl.metadata.json"), sessionMetadataPath(path));
    await cp(join(bundle, "session.jsonl.name.json"), sessionNamePath(path));
    const restored = await SessionStore.open(path);
    expect(restored.archived()).toBe(true);
    expect(restored.name()).toBe("Crow's map");
});

test("fork omits a source name and rewind preserves it", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vera-archive-fork-"));
    directories.push(directory);
    const path = join(directory, "source.jsonl");
    const source = await SessionStore.create(path, { sessionId: "source", cwd: directory });
    const first = await source.appendMessage({ role: "user", content: [{ type: "text", text: "First map" }] });
    await source.appendName("Crow's map");
    const second = await source.appendMessage({ role: "user", content: [{ type: "text", text: "x".repeat(100_000) }] });
    const fork = await createSessionBranch({ source, destinationPath: join(directory, "fork.jsonl"), sessionId: "fork", position: "before", entryId: second.id });
    expect(fork.store.name()).toBeUndefined();
    expect((await readSessionIndexMetadata(fork.store.path)).title).toBe("First map");
    await source.rewindBefore(first.id);
    expect(source.name()).toBe("Crow's map");
    expect((await readSessionIndexMetadata(path)).title).toBe("Crow's map");
});

test("workspace move preserves archive metadata", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vera-archive-move-"));
    directories.push(directory);
    const path = join(directory, "session.jsonl");
    const store = await SessionStore.create(path, { sessionId: "move", cwd: directory });
    await store.appendName("Crow's map");
    await store.setArchived(true);
    await rewriteSessionCwd(path, join(directory, "workspace"));
    const moved = await SessionStore.open(path);
    expect(moved.archived()).toBe(true);
    expect(moved.name()).toBe("Crow's map");
});

test("trash rollback restores metadata after removal failure", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vera-archive-rollback-"));
    directories.push(directory);
    const path = join(directory, "session.jsonl");
    const store = await SessionStore.create(path, { sessionId: "rollback", cwd: directory });
    await store.setArchived(true);
    await expect(trashSessionArtifacts({ sessionPath: path, attachmentsPath: `${path}.attachments`, filesPath: join(directory, "files") }, {
        moveToTrash: async () => {},
        removeOriginal: async (item) => {
            if (item === path) throw new Error("removal failed");
            await rm(item, { recursive: true });
        },
    })).rejects.toThrow("removal failed");
    expect((await SessionStore.open(path)).archived()).toBe(true);
});
