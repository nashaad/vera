import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { FileEditRead, FileEditSave } from "../../clients/ui/src/protocol/bridge.ts";
import {
    advanceCleanDraft,
    changeDraftText,
    closeDraftTab,
    dirtyDrafts,
    discardAllDrafts,
    discardDraft,
    draftTabCurrent,
    draftText,
    fileDraftSession,
    fileTabsSnapshot,
    openDraftTab,
    saveDraft,
    saveAllDrafts,
    setDraftTabMode,
    startDraft,
} from "../../clients/ui/src/views/file-drafts.ts";
import { fileTabDirty } from "../../clients/ui/src/views/file-tabs.ts";

function readOf(text: string): Extract<FileEditRead, { readonly ok: true }> {
    return { ok: true, text, revision: "a".repeat(64), size: text.length, lines: 1, bom: false, eol: "\n" };
}

function readWith(text: string, revision: string): Extract<FileEditRead, { readonly ok: true }> {
    return { ok: true, text, revision, size: text.length, lines: 1, bom: false, eol: "\n" };
}

function deferredSave() {
    let release: (result: FileEditSave) => void = () => {};
    const calls: Array<{ agentId: string; path: string; revision: string; text: string }> = [];
    const promise = new Promise<FileEditSave>((resolve) => { release = resolve; });
    const win = globalThis as unknown as { window?: { veraDesktop?: unknown } };
    win.window = {
        veraDesktop: {
            saveFileEdit: (agentId: string, path: string, revision: string, text: string) => {
                calls.push({ agentId, path, revision, text });
                return promise;
            },
        },
    };
    return { calls, release };
}

test("@core a clean draft follows disk unless it is dirty when the read returns", () => {
    const key = `refresh-${Math.random()}`;
    const session = fileDraftSession(key, "crow", "/work");
    startDraft(session, "/work/one.ts", readOf("one"));
    expect(advanceCleanDraft(session, "/work/one.ts", readWith("two", "b".repeat(64)))).toBe(true);
    expect(draftText(session, "/work/one.ts")).toBe("two");
    expect(fileTabsSnapshot(session).tabs[0]?.draft?.sourceVersion).toBe(2);
    expect(advanceCleanDraft(session, "/work/one.ts", readWith("two", "b".repeat(64)))).toBe(false);
    changeDraftText(session, "/work/one.ts", "mine");
    expect(advanceCleanDraft(session, "/work/one.ts", readWith("external", "c".repeat(64)))).toBe(false);
    expect(draftText(session, "/work/one.ts")).toBe("mine");
    expect(fileTabsSnapshot(session).tabs[0]?.draft?.sourceVersion).toBe(2);
    discardAllDrafts();
});

test("@core an edit read for a closed or replaced tab is ignored", () => {
    const key = `stale-read-${Math.random()}`;
    const session = fileDraftSession(key, "crow", "/work");
    openDraftTab(session, "/work/one.ts");
    const tab = fileTabsSnapshot(session).tabs[0]!;
    closeDraftTab(session, "/work/one.ts");
    expect(draftTabCurrent(session, "/work/one.ts", tab)).toBe(false);
    openDraftTab(session, "/work/one.ts");
    expect(draftTabCurrent(session, "/work/one.ts", tab)).toBe(false);
    const reopened = fileTabsSnapshot(session).tabs[0]!;
    expect(draftTabCurrent(session, "/work/one.ts", reopened)).toBe(true);
    startDraft(session, "/work/one.ts", readOf("text"));
    expect(draftTabCurrent(session, "/work/one.ts", reopened)).toBe(false);
    discardAllDrafts();
    closeDraftTab(session, "/work/one.ts");
});


test("@core a save response for a replaced draft does not change the new draft", async () => {
    const key = `stale-save-${Math.random()}`;
    const session = fileDraftSession(key, "crow", "/work");
    startDraft(session, "/work/one.ts", readOf("first"));
    changeDraftText(session, "/work/one.ts", "second");
    const { release } = deferredSave();
    const saving = saveDraft(session, "/work/one.ts");
    discardDraft(session, "/work/one.ts");
    startDraft(session, "/work/one.ts", readOf("reopened"));
    release({ ok: true, revision: "b".repeat(64), size: 8, lines: 1 });
    expect((await saving).ok).toBe(true);
    expect(draftText(session, "/work/one.ts")).toBe("reopened");
    expect(fileTabsSnapshot(session).tabs[0]?.draft?.revision).toBe("a".repeat(64));
    expect(fileTabDirty(fileTabsSnapshot(session).tabs[0]!)).toBe(false);
    discardAllDrafts();
});


test("@core a save response keeps edits typed while the request was in flight", async () => {
    const key = `baseline-${Math.random()}`;
    const session = fileDraftSession(key, "crow", "/work");
    startDraft(session, "/work/one.ts", readOf("first"));
    changeDraftText(session, "/work/one.ts", "second");
    const { calls, release } = deferredSave();
    const saving = saveDraft(session, "/work/one.ts");
    changeDraftText(session, "/work/one.ts", "third");
    release({ ok: true, revision: "b".repeat(64), size: 5, lines: 1 });
    expect((await saving).ok).toBe(true);
    expect(calls[0]?.text).toBe("second");
    expect(fileTabDirty(fileTabsSnapshot(session).tabs[0]!)).toBe(true);
    expect(draftText(session, "/work/one.ts")).toBe("third");
    expect(fileTabsSnapshot(session).tabs[0]?.draft?.revision).toBe("b".repeat(64));
    discardAllDrafts();
});

test("@core a second save uses the baseline written by the first", async () => {
    const key = `baseline2-${Math.random()}`;
    const session = fileDraftSession(key, "crow", "/work");
    startDraft(session, "/work/one.ts", readOf("first"));
    changeDraftText(session, "/work/one.ts", "second");
    const firstDeferred = deferredSave();
    const first = saveDraft(session, "/work/one.ts");
    firstDeferred.release({ ok: true, revision: "b".repeat(64), size: 5, lines: 1 });
    await first;
    changeDraftText(session, "/work/one.ts", "third");
    const secondDeferred = deferredSave();
    const second = saveDraft(session, "/work/one.ts");
    secondDeferred.release({ ok: true, revision: "c".repeat(64), size: 5, lines: 1 });
    await second;
    const calls = [...firstDeferred.calls, ...secondDeferred.calls];
    expect(calls.map((call) => call.revision)).toEqual(["a".repeat(64), "b".repeat(64)]);
    expect(calls.map((call) => call.text)).toEqual(["second", "third"]);
    expect(fileTabDirty(fileTabsSnapshot(session).tabs[0]!)).toBe(false);
    discardAllDrafts();
});


test("@core dirty drafts survive a session switch and can be discarded", () => {
    const firstKey = `switch-a-${Math.random()}`;
    const secondKey = `switch-b-${Math.random()}`;
    const first = fileDraftSession(firstKey, "crow", "/one");
    startDraft(first, "/one/file.ts", readOf("draft"));
    changeDraftText(first, "/one/file.ts", "edited");
    fileDraftSession(secondKey, "crow", "/two");
    expect(dirtyDrafts().some((draft) => draft.key === firstKey && draft.path === "/one/file.ts")).toBe(true);
    expect(draftText(first, "/one/file.ts")).toBe("edited");
    expect(fileTabDirty(fileTabsSnapshot(first).tabs[0]!)).toBe(true);
    discardAllDrafts();
    expect(dirtyDrafts().some((draft) => draft.key === firstKey)).toBe(false);
    expect(fileTabDirty(fileTabsSnapshot(first).tabs[0]!)).toBe(false);
});

test("@core a Markdown preview leaves disk untouched and keeps the draft in Source", async () => {
    const folder = await mkdtemp(join(tmpdir(), "vera-md-draft-"));
    const path = join(folder, "note.md");
    const session = fileDraftSession(`markdown-${Math.random()}`, "crow", folder);
    try {
        await writeFile(path, "disk");
        openDraftTab(session, path);
        expect(startDraft(session, path, readOf(await readFile(path, "utf8")))).toBe(true);
        changeDraftText(session, path, "unsaved");
        const { calls } = deferredSave();
        setDraftTabMode(session, path, "preview");
        expect(fileTabsSnapshot(session).tabs[0]?.mode).toBe("preview");
        expect(draftText(session, path)).toBe("unsaved");
        expect(calls).toHaveLength(0);
        expect(await readFile(path, "utf8")).toBe("disk");
        setDraftTabMode(session, path, "source");
        expect(fileTabsSnapshot(session).tabs[0]?.editing).toBe(true);
        expect(fileTabDirty(fileTabsSnapshot(session).tabs[0]!)).toBe(true);
        expect(draftText(session, path)).toBe("unsaved");
        openDraftTab(session, path, { line: 3 });
        expect(fileTabsSnapshot(session).tabs[0]?.mode).toBe("source");
        expect(draftText(session, path)).toBe("unsaved");
        expect(calls).toHaveLength(0);
        expect(await readFile(path, "utf8")).toBe("disk");
    } finally {
        discardAllDrafts();
        closeDraftTab(session, path);
        await rm(folder, { recursive: true, force: true });
    }
});

test("the draft budget counts retained text in other sessions", () => {
    const key = `budget-${Math.random()}`;
    const session = fileDraftSession(key, "crow", "/work");
    startDraft(session, "/work/big.ts", readOf("a".repeat(4 * 1024 * 1024 - 2)));
    expect(startDraft(session, "/work/small.ts", readOf("tiny"))).toBe(false);
    discardAllDrafts();
});

test("@core growth over the per-file cap blocks the save and keeps the draft", async () => {
    const key = `growth-${Math.random()}`;
    const session = fileDraftSession(key, "crow", "/work");
    startDraft(session, "/work/grow.ts", readOf("a"));
    changeDraftText(session, "/work/grow.ts", "a".repeat(2 * 1024 * 1024 + 1));
    expect(fileTabsSnapshot(session).tabs[0]?.draft?.overBudget).toBe(true);
    expect(draftText(session, "/work/grow.ts")?.length).toBe(2 * 1024 * 1024 + 1);
    const { calls } = deferredSave();
    const result = await saveDraft(session, "/work/grow.ts");
    expect(result.ok).toBe(false);
    expect(calls).toHaveLength(0);
    expect(fileTabsSnapshot(session).tabs[0]?.draft?.dirty).toBe(true);
    discardAllDrafts();
});

test("@core an inactive dirty session is kept and named on window close", async () => {
    const key = `inactive-${Math.random()}`;
    const session = fileDraftSession(key, "crow", "/work");
    startDraft(session, "/work/away.ts", readOf("one"));
    changeDraftText(session, "/work/away.ts", "two");
    const result = await saveAllDrafts();
    expect(result).toEqual({ ok: false, reason: "Reopen the session for /work to save this file." });
    expect(draftText(session, "/work/away.ts")).toBe("two");
    expect(fileTabDirty(fileTabsSnapshot(session).tabs[0]!)).toBe(true);
    discardAllDrafts();
});
