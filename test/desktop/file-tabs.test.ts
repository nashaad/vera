import { describe, expect, test } from "bun:test";

import {
    activateFileTab,
    ALL_TABS_DIRTY_NOTICE,
    beginFileEdit,
    closeAllFileTabs,
    closeFileTab,
    DEFAULT_FILE_MENU_SETTINGS,
    emptyFileTabs,
    fileTabDirty,
    fileTabLabels,
    FILE_TAB_LIMIT,
    isMarkdownFile,
    markFileDraftDirty,
    openFileTab,
    setFileTabMode,
    updateFileMenuSettings,
} from "../../clients/ui/src/views/file-tabs.ts";

function makeDirty(state: ReturnType<typeof emptyFileTabs>, path: string) {
    let next = beginFileEdit(state, path, { revision: "a".repeat(64), size: 1, lines: 1, dirty: false, overBudget: false, sourceVersion: 1 });
    next = markFileDraftDirty(next, path, true, 1);
    return next;
}

describe("Files tabs", () => {
    test("@core a preview is replaced by the next preview, while kept opens remain", () => {
        let state = emptyFileTabs();
        state = openFileTab(state, "/work/src/one.ts", { preview: true });
        state = openFileTab(state, "/work/src/two.ts", { preview: true });
        expect(state.tabs.map((tab) => tab.path)).toEqual(["/work/src/two.ts"]);
        state = openFileTab(state, "/work/src/two.ts", { keep: true });
        state = openFileTab(state, "/work/src/three.ts", { preview: true });
        expect(state.tabs.map((tab) => [tab.path, tab.preview])).toEqual([
            ["/work/src/two.ts", false],
            ["/work/src/three.ts", true],
        ]);
    });

    test("opening an existing kept tab does not close the current preview", () => {
        let state = openFileTab(emptyFileTabs(), "/work/kept.ts", { keep: true });
        state = openFileTab(state, "/work/preview.ts", { preview: true });
        state = openFileTab(state, "/work/kept.ts", { preview: true });
        expect(state.tabs.map((tab) => [tab.path, tab.preview])).toEqual([
            ["/work/kept.ts", false],
            ["/work/preview.ts", true],
        ]);
    });

    test("a requested open keeps a preview, and preview-off opens are kept", () => {
        let state = openFileTab(emptyFileTabs(), "/work/a.ts", { preview: true });
        state = openFileTab(state, "/work/a.ts", { keep: true });
        state = openFileTab(state, "/work/b.ts");
        expect(state.tabs.map((tab) => tab.preview)).toEqual([false, false]);
    });

    test("@core the cap evicts the least recently used kept tab and protects active", () => {
        let state = emptyFileTabs();
        for (let index = 0; index < FILE_TAB_LIMIT; index += 1) {
            state = openFileTab(state, `/work/${index}.ts`);
        }
        state = activateFileTab(state, "/work/0.ts");
        state = openFileTab(state, "/work/new.ts");
        expect(state.tabs).toHaveLength(FILE_TAB_LIMIT);
        expect(state.tabs.some((tab) => tab.path === "/work/0.ts")).toBe(true);
        expect(state.tabs.some((tab) => tab.path === "/work/1.ts")).toBe(false);
        expect(state.activePath).toBe("/work/new.ts");
    });

    test("Source and Preview mode stays with an open tab and is released on close", () => {
        let state = openFileTab(emptyFileTabs(), "/work/a.html");
        expect(state.tabs[0]?.mode).toBe("source");
        state = setFileTabMode(state, "/work/a.html", "preview");
        state = openFileTab(state, "/work/b.html");
        state = activateFileTab(state, "/work/a.html");
        expect(state.tabs.find((tab) => tab.path === "/work/a.html")?.mode).toBe("preview");
        state = closeFileTab(state, "/work/a.html");
        state = openFileTab(state, "/work/a.html");
        expect(state.tabs.find((tab) => tab.path === "/work/a.html")?.mode).toBe("source");
    });

    test("@core Markdown suffixes open in Source like other files", () => {
        for (const path of ["/work/a.md", "/work/a.MD", "/work/a.markdown", "/work/a.MarkDown"]) {
            expect(isMarkdownFile(path)).toBe(true);
            expect(openFileTab(emptyFileTabs(), path).tabs[0]?.mode).toBe("source");
        }
        for (const path of ["/work/a.md.txt", "/work/a.mdx", "/work/.md/file.txt", "/work/a.html", "/work/a.ts"]) {
            expect(isMarkdownFile(path)).toBe(false);
            expect(openFileTab(emptyFileTabs(), path).tabs[0]?.mode).toBe("source");
        }
    });

    test("Markdown mode is per tab and closing resets the default", () => {
        let state = openFileTab(emptyFileTabs(), "/work/a.md");
        state = setFileTabMode(state, "/work/a.md", "preview");
        state = openFileTab(state, "/work/b.markdown");
        expect(state.tabs[1]?.mode).toBe("source");
        state = openFileTab(state, "/work/a.md");
        expect(state.tabs[0]?.mode).toBe("preview");
        state = openFileTab(state, "/work/b.markdown");
        state = activateFileTab(state, "/work/a.md");
        expect(state.tabs[0]?.mode).toBe("preview");
        state = closeFileTab(state, "/work/a.md");
        state = openFileTab(state, "/work/a.md");
        expect(state.tabs.find((tab) => tab.path === "/work/a.md")?.mode).toBe("source");
    });

    test("a targeted Markdown line opens Source and keeps an existing draft", () => {
        let state = openFileTab(emptyFileTabs(), "/work/a.md", { line: 4 });
        expect(state.tabs[0]?.mode).toBe("source");
        state = makeDirty(state, "/work/a.md");
        state = setFileTabMode(state, "/work/a.md", "preview");
        const draft = state.tabs[0]?.draft;
        state = openFileTab(state, "/work/a.md", { line: 7 });
        expect(state.tabs[0]?.mode).toBe("source");
        expect(state.tabs[0]?.editing).toBe(true);
        expect(state.tabs[0]?.draft).toBe(draft);
        expect(fileTabDirty(state.tabs[0]!)).toBe(true);
        state = setFileTabMode(state, "/work/a.md", "preview");
        state = openFileTab(state, "/work/a.md");
        expect(state.tabs[0]?.mode).toBe("preview");
        for (const line of [0, -1, 1.5, NaN, Infinity]) {
            expect(openFileTab(state, "/work/a.md", { line }).tabs[0]?.mode).toBe("preview");
        }
    });

    test("closing tabs selects the most recently used remaining tab; close-all clears", () => {
        let state = emptyFileTabs();
        state = openFileTab(state, "/work/a.ts");
        state = openFileTab(state, "/work/b.ts");
        state = activateFileTab(state, "/work/a.ts");
        state = closeFileTab(state, "/work/a.ts");
        expect(state.activePath).toBe("/work/b.ts");
        state = closeAllFileTabs(state);
        expect(state.tabs).toEqual([]);
        expect(state.activePath).toBeNull();
    });

    test("@core the cap stays hard when every tab is dirty and keeps the current tab selected", () => {
        let state = emptyFileTabs();
        for (let index = 0; index < FILE_TAB_LIMIT; index += 1) {
            state = openFileTab(state, `/work/${index}.ts`);
            state = makeDirty(state, `/work/${index}.ts`);
        }
        state = activateFileTab(state, "/work/4.ts");
        state = openFileTab(state, "/work/new.ts");
        expect(state.tabs).toHaveLength(FILE_TAB_LIMIT);
        expect(state.tabs.some((tab) => tab.path === "/work/new.ts")).toBe(false);
        expect(state.activePath).toBe("/work/4.ts");
        expect(state.notice).toBe(ALL_TABS_DIRTY_NOTICE);
    });

    test("@core a dirty preview is not replaced by the next preview", () => {
        let state = openFileTab(emptyFileTabs(), "/work/dirty.ts", { preview: true });
        state = makeDirty(state, "/work/dirty.ts");
        state = openFileTab(state, "/work/next.ts", { preview: true });
        expect(state.tabs.map((tab) => tab.path)).toEqual(["/work/dirty.ts", "/work/next.ts"]);
        expect(fileTabDirty(state.tabs[0]!)).toBe(true);
    });

    test("labels add the shortest parent suffix only for basename collisions", () => {
        expect(fileTabLabels(["/a/src/index.ts", "/b/test/index.ts", "/a/readme.md"])).toEqual([
            { path: "/a/src/index.ts", label: "src/index.ts" },
            { path: "/b/test/index.ts", label: "test/index.ts" },
            { path: "/a/readme.md", label: "readme.md" },
        ]);
    });
});

describe("Files menu settings", () => {
    test("defaults to preview tabs, word wrap, a right tree, and tab size four", () => {
        expect(DEFAULT_FILE_MENU_SETTINGS).toEqual({
            previewTabs: true,
            wordWrap: true,
            treePosition: "right",
            scrollPastEnd: false,
            tabSize: 4,
        });
    });

    test("updates allowed menu settings without exposing excluded options", () => {
        expect(updateFileMenuSettings(DEFAULT_FILE_MENU_SETTINGS, {
            previewTabs: false,
            treePosition: "left",
            scrollPastEnd: true,
            tabSize: 8,
        })).toEqual({
            previewTabs: false,
            wordWrap: true,
            treePosition: "left",
            scrollPastEnd: true,
            tabSize: 8,
        });
    });
});
