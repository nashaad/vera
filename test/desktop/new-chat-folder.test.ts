import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
    currentNewChatFolder,
    publishNewChatFolder,
    rememberedNewChatFolder,
    rememberNewChatFolder,
    subscribeNewChatFolder,
} from "../../clients/ui/src/composer/newChatFolder.ts";
import type { DesktopBridge, FileEditRead } from "../../clients/ui/src/protocol/bridge.ts";
import type { ActiveSession } from "../../clients/ui/src/session/activeSession.ts";
import { FilePreview, type FilePreviewProps } from "../../clients/ui/src/views/FilePreview.tsx";
import { fileDraftSession, openDraftTab, saveDraft, startDraft } from "../../clients/ui/src/views/file-drafts.ts";
import { filesSource } from "../../clients/ui/src/views/files-source.ts";

const bridge = {} as DesktopBridge;
const home = { kind: "home" } as const;
const sessionRoute = { kind: "session", agentId: "crow", title: "Crow" } as const;
const session = { agentId: "crow", contentId: "tab.crow", folder: "/nest", bridge } as ActiveSession;

test("@core the active composer's folder publishes, switches and clears without a stale withdrawal", () => {
    const changes: Array<string | undefined> = [];
    const unsubscribe = subscribeNewChatFolder(() => changes.push(currentNewChatFolder()?.folder));
    const first = publishNewChatFolder({ bridge, folder: "/nest", route: home });
    expect(currentNewChatFolder()?.folder).toBe("/nest");
    const second = publishNewChatFolder({ bridge, folder: "/shore", route: home });
    first();
    expect(currentNewChatFolder()?.folder).toBe("/shore");
    second();
    expect(currentNewChatFolder()).toBeUndefined();
    unsubscribe();
    expect(changes).toEqual(["/nest", "/shore", undefined]);
});

test("@core a New Chat folder stays published when a newer composer withdraws", () => {
    const first = publishNewChatFolder({ bridge, folder: "/nest", route: home });
    const second = publishNewChatFolder({ bridge, folder: "/shore", route: home });
    const third = publishNewChatFolder({ bridge, folder: "/creek", route: home });
    expect(currentNewChatFolder()?.folder).toBe("/creek");
    third();
    expect(currentNewChatFolder()?.folder).toBe("/shore");
    second();
    expect(currentNewChatFolder()?.folder).toBe("/nest");
    first();
    expect(currentNewChatFolder()).toBeUndefined();
});

test("@core each New Chat history entry retains its own selected folder", () => {
    const first = { kind: "home" } as const;
    const second = { kind: "home" } as const;
    expect(rememberedNewChatFolder(first, undefined)).toBeUndefined();
    rememberNewChatFolder(first, "/nest");
    rememberNewChatFolder(second, "/shore");
    expect(rememberedNewChatFolder(first, undefined)).toBe("/nest");
    expect(rememberedNewChatFolder(second, undefined)).toBe("/shore");
    expect(rememberedNewChatFolder({ kind: "home" }, "/default")).toBe("/default");
    rememberNewChatFolder(first, undefined);
    expect(rememberedNewChatFolder(first, "/default")).toBeUndefined();
});

test("@core Files follows the active New Chat folder and a session takes precedence on its page", () => {
    const nest = { bridge, folder: "/nest", route: home };
    const shore = { bridge, folder: "/shore", route: home };
    expect(filesSource(home, undefined, nest)).toEqual({ kind: "new-chat", bridge, folder: "/nest" });
    expect(filesSource(home, session, shore)).toEqual({ kind: "new-chat", bridge, folder: "/shore" });
    expect(filesSource(sessionRoute, session, shore)).toEqual({ kind: "session", bridge, folder: "/nest", session });
    expect(filesSource(home, undefined, nest)).toEqual({ kind: "new-chat", bridge, folder: "/nest" });
});

test("@core Files follows a primary session retained in the visible right pane", () => {
    const newChat = { bridge, folder: "/shore", route: home };
    const right = { visible: true, tabs: [{ id: "tab.crow" }] };
    const source = { kind: "session" as const, bridge, folder: "/nest", session };
    expect(filesSource(home, session, newChat, right)).toEqual(source);
    expect(filesSource({ kind: "extension", path: "/x/notes", title: "Notes" }, session, newChat, right)).toEqual(source);
    expect(filesSource(home, session, newChat, { ...right, visible: false })).toEqual({ kind: "new-chat", bridge, folder: "/shore" });
    expect(filesSource(home, session, newChat, { ...right, tabs: [{ id: "other" }] })).toEqual({ kind: "new-chat", bridge, folder: "/shore" });
    expect(filesSource(home, { ...session, folder: undefined }, newChat, right)).toEqual({ kind: "empty", reason: "This session has no folder." });
    expect(filesSource({ ...sessionRoute, agentId: "other" }, session, newChat, right)).toEqual({ kind: "empty", reason: "Open a session to see its files." });
});

test("@core a previous New Chat page cannot supply the active page's Files", () => {
    const otherHome = { kind: "home" } as const;
    const oldFolder = { bridge, folder: "/nest", route: home };
    const newFolder = { bridge, folder: "/shore", route: otherHome };
    expect(filesSource(otherHome, undefined, oldFolder)).toEqual({ kind: "empty", reason: "Pick a folder to see its files." });
    expect(filesSource(otherHome, undefined, newFolder)).toEqual({ kind: "new-chat", bridge, folder: "/shore" });
    expect(filesSource(home, undefined, newFolder)).toEqual({ kind: "empty", reason: "Pick a folder to see its files." });
});

test("@core Files never substitutes a draft folder for a missing or different active session", () => {
    const newChat = { bridge, folder: "/shore", route: home };
    expect(filesSource(sessionRoute, undefined, newChat)).toEqual({ kind: "empty", reason: "Open a session to see its files." });
    expect(filesSource(sessionRoute, { ...session, agentId: "other" }, newChat)).toEqual({ kind: "empty", reason: "Open a session to see its files." });
    expect(filesSource(sessionRoute, { ...session, folder: undefined }, newChat)).toEqual({ kind: "empty", reason: "This session has no folder." });
    expect(filesSource(home, undefined, { bridge, folder: undefined, route: home })).toEqual({ kind: "empty", reason: "Pick a folder to see its files." });
    expect(filesSource({ kind: "settings" }, session, newChat)).toEqual({ kind: "empty", reason: "Open a session to see its files." });
});

test("@core a folder without a session cannot start or save an edit", async () => {
    const draft = fileDraftSession("new-chat-test", undefined, "/nest");
    const path = "/nest/map.txt";
    const read: Extract<FileEditRead, { readonly ok: true }> = {
        ok: true, text: "map", revision: "a".repeat(64), size: 3, lines: 1, bom: false, eol: "\n",
    };
    openDraftTab(draft, path);
    expect(startDraft(draft, path, read)).toBe(false);
    expect(await saveDraft(draft, path)).toEqual({ ok: false, kind: "error", reason: "Open a session to save this file." });
});

function preview(sessionId: string | undefined): string {
    const props: FilePreviewProps = {
        bridge, folder: "/nest", path: "/nest/map.txt", sessionId,
        visible: true, running: false, mode: "source", onModeChange: () => {},
        wordWrap: true, scrollPastEnd: false, tabSize: 4, editing: false, dirty: false,
        overBudget: false, draftText: "", draftSize: 0, sourceVersion: 1, saving: false, notice: undefined,
        findRequest: 0, reloadVersion: 0, onBeginEdit: () => {}, onSave: () => {},
        onDraftChange: () => {}, onCleanDisk: () => {}, onCompare: () => {}, onDismissNotice: () => {},
    };
    return renderToStaticMarkup(createElement(FilePreview, props));
}

test("@core the Source view offers Edit only with a session", () => {
    expect(preview(undefined)).not.toContain(">Edit</button>");
    expect(preview("crow")).toContain(">Edit</button>");
});
