import { expect, test } from "bun:test";

import { CHATS_TITLE, folderName, rowFolderName, rowFolderPath, waitingCount } from "../../clients/ui/src/protocol/sessionGroups.ts";
import type { SessionRow } from "../../clients/ui/src/protocol/sessions.ts";
import { buildSidebarTree, limitSidebarChats, sidebarRowEntries, withoutFamilies, type SidebarNode, type SidebarTree } from "../../clients/ui/src/protocol/sidebarTree.ts";

function row(id: string, workspace: string, extra: Partial<SessionRow> = {}): SessionRow {
    return { id, name: id, workspace, status: "idle", live: false, chat: false, ...extra };
}

function nodeShape(node: SidebarNode): unknown {
    return [node.row.id, node.children.map(nodeShape)];
}

function shape(tree: SidebarTree): unknown {
    return tree.sections.map((section) => [section.title, section.kind, section.folderRow, section.nodes.map(nodeShape)]);
}

test("@core grouping follows the folder, flat and single-row table", () => {
    const rows = [
        row("a", "/p/crow"),
        row("b", "/p/crow"),
        row("match", "/p/parrot", { name: "parrot" }),
        row("named", "/p/heron", { name: "Trace the reef" }),
    ];
    expect(shape(buildSidebarTree(rows, [], "none"))).toEqual([
        ["", "flat", false, [["a", []], ["b", []], ["match", []], ["named", []]]],
    ]);
    expect(shape(buildSidebarTree(rows, [], "folder"))).toEqual([
        ["crow", "folder", false, [["a", []], ["b", []]]],
        ["parrot", "folder", true, [["match", []]]],
        ["heron", "folder", false, [["named", []]]],
    ]);
});

test("@core every subagent sits under its direct parent at any depth", () => {
    const rows = [
        row("grandchild", "/elsewhere", { parentId: "child" }),
        row("parent", "/p"),
        row("other", "/q", { parentId: "parent" }),
        row("child", "/p", { parentId: "parent" }),
        row("great", "/x", { parentId: "grandchild" }),
        row("orphan", "/p", { parentId: "gone" }),
    ];
    const tree = buildSidebarTree(rows, [], "folder");
    expect(tree.sections.map((section) => [section.title, section.nodes.map(nodeShape)])).toEqual([
        ["p", [["parent", [["other", []], ["child", [["grandchild", [["great", []]]]]]]], ["orphan", []]]],
    ]);
    expect(sidebarRowEntries(tree).map((entry) => [entry.row.id, entry.nested])).toEqual([
        ["parent", false],
        ["other", true],
        ["child", true],
        ["grandchild", true],
        ["great", true],
        ["orphan", false],
    ]);
});

test("@core only top-level sessions are pinned, in pin order, with their descendants", () => {
    const rows = [
        row("a", "/p"),
        row("parent", "/p"),
        row("kid", "/q", { parentId: "parent" }),
        row("b", "/r"),
    ];
    const tree = buildSidebarTree(rows, ["b", "kid", "gone", "parent", "b"], "folder");
    expect(tree.sections.map((section) => [section.title, section.nodes.map(nodeShape)])).toEqual([
        ["Pinned", [["b", []], ["parent", [["kid", []]]]]],
        ["p", [["a", []]]],
    ]);
});

test("@core a stale pin stays in the file and is ignored when rendering", () => {
    const rows = [row("a", "/p"), row("b", "/p")];
    const pins = ["gone", "b"];
    expect(shape(buildSidebarTree(rows, pins, "none"))).toEqual([
        ["Pinned", "pinned", false, [["b", []]]],
        ["", "flat", false, [["a", []]]],
    ]);
    expect(pins).toEqual(["gone", "b"]);
});

test("unpinning returns a root to the host's order", () => {
    const rows = [row("first", "/p"), row("second", "/p"), row("third", "/p")];
    expect(shape(buildSidebarTree(rows, ["second"], "none"))).toEqual([
        ["Pinned", "pinned", false, [["second", []]]],
        ["", "flat", false, [["first", []], ["third", []]]],
    ]);
    expect(shape(buildSidebarTree(rows, [], "none"))).toEqual([
        ["", "flat", false, [["first", []], ["second", []], ["third", []]]],
    ]);
});

test("pinning one of two sessions keeps the folder heading and the sibling's own name", () => {
    const rows = [row("one", "/p/crow"), row("two", "/p/crow", { name: "Two crows" })];
    const tree = buildSidebarTree(rows, ["one"], "folder");
    expect(shape(tree)).toEqual([
        ["Pinned", "pinned", false, [["one", []]]],
        ["crow", "folder", false, [["two", []]]],
    ]);
});

test("a folder heading disappears when all its sessions are pinned", () => {
    const tree = buildSidebarTree([row("only", "/p/crow")], ["only"], "folder");
    expect(shape(tree)).toEqual([["Pinned", "pinned", false, [["only", []]]]]);
});

test("a pinned child does not leave its parent", () => {
    const rows = [row("parent", "/p"), row("kid", "/p", { parentId: "parent" })];
    const tree = buildSidebarTree(rows, ["kid"], "none");
    expect(shape(tree)).toEqual([
        ["", "flat", false, [["parent", [["kid", []]]]]],
    ]);
});

test("@core chats keep one Chats heading under Folder and join the flat list under None", () => {
    const folder = "/h/sessions/c1.jsonl.files";
    const rows = [
        row("c1", folder, { chat: true }),
        row("kid", folder, { parentId: "c1" }),
        row("a", "/p/crow"),
        row("c2", folder, { chat: true }),
    ];
    expect(shape(buildSidebarTree(rows, [], "folder"))).toEqual([
        [CHATS_TITLE, "chats", false, [["c1", [["kid", []]]], ["c2", []]]],
        ["crow", "folder", false, [["a", []]]],
    ]);
    expect(shape(buildSidebarTree(rows, [], "none"))).toEqual([
        ["", "flat", false, [["c1", [["kid", []]]], ["a", []], ["c2", []]]],
    ]);
});

test("@core archived families sit last, keep their nesting and their pins wait in the file", () => {
    const rows = [
        row("folder", "/p"),
        row("parent", "/chat.files", { chat: true, archived: true }),
        row("child", "/q", { parentId: "parent" }),
        row("grandchild", "/q", { parentId: "child", status: "waiting" }),
    ];
    const pins = ["child", "parent"];
    const tree = buildSidebarTree(rows, pins, "folder");
    expect(shape(tree)).toEqual([
        ["p", "folder", false, [["folder", []]]],
        ["Archived", "archived", false, [["parent", [["child", [["grandchild", []]]]]]]],
    ]);
    expect(tree.sections[1]?.nodes[0]?.children[0]?.archiveRoot.id).toBe("parent");
    expect(pins).toEqual(["child", "parent"]);
    expect(waitingCount(rows)).toBe(1);
    const restored = buildSidebarTree(rows.map((entry) => ({ ...entry, archived: false })), pins, "folder");
    expect(shape(restored)).toEqual([
        ["Pinned", "pinned", false, [["parent", [["child", [["grandchild", []]]]]]]],
        ["p", "folder", false, [["folder", []]]],
    ]);
});

test("a descendant marked archived takes its whole family with it", () => {
    const rows = [row("parent", "/p"), row("kid", "/p", { parentId: "parent", archived: true })];
    const tree = buildSidebarTree(rows, ["parent"], "none");
    expect(shape(tree)).toEqual([
        ["Archived", "archived", false, [["parent", [["kid", []]]]]],
    ]);
});

test("archived roots are not promoted to Pinned", () => {
    const rows = [row("old", "/p", { archived: true }), row("new", "/p")];
    const tree = buildSidebarTree(rows, ["old"], "folder");
    expect(shape(tree)).toEqual([
        ["p", "folder", false, [["new", []]]],
        ["Archived", "archived", false, [["old", []]]],
    ]);
});

test("a child in another folder follows its parent, and an absent parent leaves a root", () => {
    const tree = buildSidebarTree([
        row("other", "/q", { parentId: "parent" }),
        row("parent", "/p"),
        row("orphan", "/r", { parentId: "gone" }),
    ], [], "folder");
    expect(shape(tree)).toEqual([
        ["p", "folder", false, [["parent", [["other", []]]]]],
        ["r", "folder", false, [["orphan", []]]],
    ]);
});

test("a loop in parent links lists every row once as a root", () => {
    const rows = [
        row("a", "/p", { parentId: "b" }),
        row("b", "/p", { parentId: "a" }),
        row("c", "/q", { parentId: "a" }),
    ];
    const tree = buildSidebarTree(rows, [], "none");
    const ids = sidebarRowEntries(tree).map((entry) => entry.row.id);
    expect(ids.sort()).toEqual(["a", "b", "c"]);
});

test("folder names, chat names and the waiting count", () => {
    const chat = row("c", "/h/sessions/c.jsonl.files", { chat: true });
    expect(rowFolderName(chat)).toBe("Chat");
    expect(rowFolderPath(chat)).toBeUndefined();
    expect(rowFolderName(row("a", "/p/crow"))).toBe("crow");
    expect(rowFolderPath(row("a", "/p/crow"))).toBe("/p/crow");
    expect(rowFolderPath(row("a", ""))).toBeUndefined();
    expect(folderName("/Users/crow/Projects/vera")).toBe("vera");
    expect(folderName("C:\\ships\\brig\\")).toBe("brig");
    expect(folderName("/")).toBe("/");
    expect(waitingCount([row("a", "/p", { status: "waiting" }), row("b", "/p", { status: "working" })])).toBe(1);
});

test("@core withoutFamilies drops owned sessions and their subagents at any depth", () => {
    const rows = [
        row("coordinator", "/p"),
        row("thread", "/p"),
        row("helper", "/p", { parentId: "thread" }),
        row("deep", "/p", { parentId: "helper" }),
        row("free", "/p"),
        row("free-kid", "/p", { parentId: "free" }),
        row("loop-a", "/p", { parentId: "loop-b" }),
        row("loop-b", "/p", { parentId: "loop-a" }),
    ];
    const kept = withoutFamilies(rows, new Set(["coordinator", "thread"]));
    expect(kept.map((entry) => entry.id)).toEqual(["free", "free-kid", "loop-a", "loop-b"]);
    expect(withoutFamilies(rows, new Set())).toBe(rows);
    expect(shape(buildSidebarTree(kept, [], "none"))).toEqual([
        ["", "flat", false, [["free", [["free-kid", []]]], ["loop-a", []], ["loop-b", []]]],
    ]);
});

test("@core withoutFamilies drops a subagent whose owned parent row is not loaded", () => {
    const rows = [row("orphan", "/p", { parentId: "thread" }), row("other", "/p", { parentId: "elsewhere" })];
    expect(withoutFamilies(rows, new Set(["thread"])).map((entry) => entry.id)).toEqual(["other"]);
});

// Rows `r0`, `r1` and so on, each older than the one before.
function aged(count: number, extra: Partial<SessionRow> = {}): SessionRow[] {
    return Array.from({ length: count }, (_, at) => row(`r${at}`, "/p", { updatedAt: 1_000 - at, ...extra }));
}

function limited(rows: readonly SessionRow[], limit = 20, open: readonly string[] = []) {
    const result = limitSidebarChats(buildSidebarTree(rows), limit, new Set(open));
    return { ...result, ids: sidebarRowEntries(result.tree).map((entry) => entry.row.id) };
}

test("@core the newest chats by update time are listed, in the order the list already has", () => {
    const rows = [...aged(25)].reverse();
    const result = limited(rows);
    expect(result.ids).toEqual(Array.from({ length: 20 }, (_, at) => `r${19 - at}`));
    expect([result.listed, result.leftOut]).toEqual([20, 5]);
});

test("@core a family counts as one chat and ranks by its newest member", () => {
    const rows = [
        row("a", "/p", { updatedAt: 30 }),
        row("old-root", "/p", { updatedAt: 1 }),
        row("new-child", "/p", { parentId: "old-root", updatedAt: 40 }),
        row("b", "/p", { updatedAt: 20 }),
    ];
    const result = limited(rows, 2);
    expect(result.ids).toEqual(["a", "old-root", "new-child"]);
    expect([result.listed, result.leftOut]).toEqual([2, 1]);
});

test("@core a chat with no usable time ranks as newest", () => {
    const rows = [row("a", "/p", { updatedAt: 30 }), row("untimed", "/p"), row("broken", "/p", { updatedAt: Number.NaN })];
    expect(limited(rows, 2).ids).toEqual(["untimed", "broken"]);
});

test("@core open, working and waiting chats are listed past the count", () => {
    const rows = [
        ...aged(2),
        row("open", "/p", { updatedAt: 3 }),
        row("working", "/p", { updatedAt: 2, status: "working" }),
        row("waiting", "/p", { updatedAt: 1, status: "waiting" }),
        row("idle", "/p", { updatedAt: 0 }),
    ];
    expect(limited(rows, 2, ["open"]).ids).toEqual(["r0", "r1", "open", "working", "waiting"]);
});

test("@core one count covers every folder group, and Pinned and Archived are outside it", () => {
    const rows = [
        row("pinned", "/a", { updatedAt: 50 }),
        row("shelved", "/a", { updatedAt: 45, archived: true }),
        row("first", "/b", { updatedAt: 40 }),
        row("second", "/c", { updatedAt: 30, chat: true }),
        row("third", "/d", { updatedAt: 20 }),
    ];
    const { tree, leftOut } = limitSidebarChats(buildSidebarTree(rows, ["pinned"], "folder"), 2, new Set());
    expect(tree.sections.map((section) => [section.kind, section.nodes.map((node) => node.row.id)])).toEqual([
        ["pinned", ["pinned"]],
        ["folder", ["first"]],
        ["chats", ["second"]],
        ["archived", ["shelved"]],
    ]);
    expect(leftOut).toBe(1);
});

test("@core the next limit lists twenty more, past chats that are already listed", () => {
    const rows = aged(60).map((entry) => entry.id === "r25" ? { ...entry, status: "working" as const } : entry);
    const first = limited(rows);
    expect(first.listed).toBe(21);
    expect(limited(rows, first.nextLimit).listed).toBe(41);
});

test("@core the next limit leaves room for rows that are not loaded yet", () => {
    const loaded = limited(aged(30));
    expect(loaded.nextLimit).toBe(40);
    expect(limited(aged(45), loaded.nextLimit).listed).toBe(40);
});

// Two folder chats on either side of two chats under the Chats heading.
function withChats(): SessionRow[] {
    return [
        row("chat-new", "/c", { updatedAt: 40, chat: true }),
        row("work-new", "/p", { updatedAt: 30 }),
        row("chat-old", "/c", { updatedAt: 20, chat: true }),
        row("work-old", "/p", { updatedAt: 10 }),
    ];
}

function chatSection(rows: readonly SessionRow[], limit: number, closed: readonly string[]) {
    const result = limitSidebarChats(buildSidebarTree(rows, [], "folder"), limit, new Set(), new Set(closed));
    const sections = result.tree.sections.map((section) => [section.kind, section.nodes.map((node) => node.row.id)]);
    return { ...result, sections };
}

test("@core a collapsed Chats heading stays and its chats use none of the count", () => {
    const result = chatSection(withChats(), 2, ["chats"]);
    expect(result.sections).toEqual([["chats", ["chat-new", "chat-old"]], ["folder", ["work-new", "work-old"]]]);
    expect([result.listed, result.leftOut]).toEqual([2, 0]);
});

test("@core an expanded Chats heading shares the count", () => {
    const result = chatSection(withChats(), 2, []);
    expect(result.sections).toEqual([["chats", ["chat-new"]], ["folder", ["work-new"]]]);
    expect([result.listed, result.leftOut]).toEqual([2, 2]);
});

test("@core an expanded Chats heading with nothing inside the count lists its newest chat", () => {
    const rows = [...aged(3), row("chat-new", "/c", { updatedAt: 2, chat: true }), row("chat-old", "/c", { updatedAt: 1, chat: true })];
    const result = chatSection(rows, 2, []);
    expect(result.sections).toEqual([["folder", ["r0", "r1"]], ["chats", ["chat-new"]]]);
    expect([result.listed, result.leftOut]).toEqual([3, 2]);
});
