import { afterAll, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSessionBranch } from "../../src/store/session-branch.ts";
import { SessionStore } from "../../src/store/session-store.ts";

const directories: string[] = [];

afterAll(() => {
    for (const directory of directories) rmSync(directory, { recursive: true, force: true });
});

async function createStore(options: { writeRoots?: string[]; addedFolders?: string[] } = {}) {
    const directory = mkdtempSync(join(tmpdir(), "session-folders-"));
    directories.push(directory);
    const path = join(directory, "session.jsonl");
    const store = await SessionStore.create(path, { sessionId: "crow", cwd: directory, ...options });
    return { path, store };
}

test("@core an added folder is listed, survives reopen, and a removed one stays removed", async () => {
    const { path, store } = await createStore();
    expect(await store.addFolder("/a")).toBe("added");
    expect(await store.addFolder("/b")).toBe("added");
    expect(store.sessionFolders()).toEqual(["/a", "/b"]);

    expect(await store.removeFolder("/b")).toBe(true);
    const reopened = await SessionStore.open(path);
    expect(reopened.sessionFolders()).toEqual(["/a"]);
    expect(reopened.addedFolders()).toEqual(["/a"]);
});

test("@core a clone keeps the folders the session has at that moment", async () => {
    const { path, store } = await createStore({ writeRoots: ["/launch", "/dropped"] });
    await store.addFolder("/a");
    await store.removeFolder("/dropped");
    await store.appendMessage({ role: "user", content: [{ type: "text", text: "hello" }] });

    const branch = await createSessionBranch({
        source: store,
        destinationPath: join(path, "..", "clone.jsonl"),
        sessionId: "clone",
        position: "at",
    });

    expect(branch.store.sessionFolders()).toEqual(["/launch", "/a"]);
    expect(branch.store.addedFolders()).toEqual(["/a"]);
});

test("adding twice or removing a folder that is not listed changes nothing", async () => {
    const { store } = await createStore();
    await store.addFolder("/a");
    expect(await store.addFolder("/a")).toBe("already_listed");
    expect(await store.removeFolder("/b")).toBe(false);
    expect(store.sessionFolders()).toEqual(["/a"]);
    expect(await store.unannouncedFolderChanges()).toHaveLength(1);
});

test("a session holds at most 16 folders", async () => {
    const { store } = await createStore();
    for (let number = 0; number < 16; number += 1) await store.addFolder(`/folder-${number}`);
    expect(await store.addFolder("/one-more")).toBe("too_many");
    expect(store.sessionFolders()).toHaveLength(16);
});

test("launch write roots are listed, keep their behavior, and can be removed", async () => {
    const { path, store } = await createStore({ writeRoots: ["/a"] });
    expect(store.sessionFolders()).toEqual(["/a"]);
    expect(store.folderWriteRoots()).toEqual(["/a"]);
    expect(store.addedFolders()).toEqual([]);
    expect(await store.unannouncedFolderChanges()).toEqual([]);

    await store.removeFolder("/a");
    const reopened = await SessionStore.open(path);
    expect(reopened.sessionFolders()).toEqual([]);
    expect(reopened.folderWriteRoots()).toEqual([]);
});

test("inherited folders are listed without a change to announce", async () => {
    const { path } = await createStore({ addedFolders: ["/a"] });
    const reopened = await SessionStore.open(path);
    expect(reopened.addedFolders()).toEqual(["/a"]);
    expect(await reopened.unannouncedFolderChanges()).toEqual([]);
});

test("a change stays unannounced until marked, across reopen", async () => {
    const { path, store } = await createStore();
    await store.addFolder("/a");
    await store.removeFolder("/a");
    const changes = await store.unannouncedFolderChanges();
    expect(changes.map(({ path: folder, change }) => [folder, change])).toEqual([["/a", "added"], ["/a", "removed"]]);

    const notice = await store.appendMessage(userMessage("notice"));
    await store.markFolderChangeAnnounced(changes[0]!.id, notice.id);
    const reopened = await SessionStore.open(path);
    expect(await reopened.unannouncedFolderChanges()).toEqual([changes[1]!]);
});

test("@core a change is told again after a rewind drops its message, across reopen", async () => {
    const { path, store } = await createStore();
    const prompt = await store.appendMessage(userMessage("hello"));
    await store.addFolder("/a");
    const [change] = await store.unannouncedFolderChanges();
    const notice = await store.appendMessage(userMessage("notice"));
    await store.markFolderChangeAnnounced(change!.id, notice.id);
    expect(await store.unannouncedFolderChanges()).toEqual([]);

    await store.rewindBefore(prompt.id);
    expect(await store.unannouncedFolderChanges()).toEqual([change!]);
    const reopened = await SessionStore.open(path);
    expect(await reopened.unannouncedFolderChanges()).toEqual([change!]);
});

test("@core a branch tells only the changes its copied messages do not carry", async () => {
    const { path, store } = await createStore();
    await store.addFolder("/a");
    const [first] = await store.unannouncedFolderChanges();
    const notice = await store.appendMessage(userMessage("notice"));
    await store.markFolderChangeAnnounced(first!.id, notice.id);
    const prompt = await store.appendMessage(userMessage("next"));
    await store.addFolder("/b");
    const second = (await store.unannouncedFolderChanges())[0]!;
    const later = await store.appendMessage(userMessage("later notice"));
    await store.markFolderChangeAnnounced(second.id, later.id);

    const branch = await createSessionBranch({
        source: store,
        destinationPath: join(path, "..", "fork.jsonl"),
        sessionId: "fork",
        position: "before",
        entryId: prompt.id,
    });

    expect(branch.store.addedFolders()).toEqual(["/a", "/b"]);
    expect(await branch.store.unannouncedFolderChanges()).toEqual([second]);
});

test("@core an added folder that became a symlink no longer widens access", async () => {
    const { path, store } = await createStore();
    const directory = realpathSync(join(path, ".."));
    const folder = join(directory, "folder");
    const elsewhere = join(directory, "elsewhere");
    mkdirSync(folder);
    mkdirSync(elsewhere);
    await store.addFolder(folder);
    expect(store.addedFolders()).toEqual([folder]);

    rmSync(folder, { recursive: true });
    symlinkSync(elsewhere, folder);
    expect(store.addedFolders()).toEqual([]);
    expect(store.sessionFolders()).toEqual([folder]);
});

test("a damaged folder record is refused on open", async () => {
    const { path, store } = await createStore();
    await store.addFolder("/a");
    appendFileSync(path, `${JSON.stringify({ type: "session_folder", id: "x", timestamp: "now", path: "relative", change: "added" })}\n`);
    await expect(SessionStore.open(path)).rejects.toThrow("folder");
});

function userMessage(text: string) {
    return { role: "user" as const, content: [{ type: "text" as const, text }] };
}
