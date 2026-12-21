import { expect, test } from "bun:test";

import { CommandRegistry } from "../../clients/ui/src/commands/registry.ts";
import { registerThemeCommands } from "../../clients/ui/src/commands/theme-commands.ts";
import { parseImportedSummary } from "../../clients/ui/src/theme/imported.ts";
import type { SessionRow } from "../../clients/ui/src/protocol/sessions.ts";
import {
    buildCommandItems,
    buildSessionItems,
    commandGroup,
    fuzzyMatch,
    labelSegments,
    PALETTE_LIMIT,
    rankItems,
    sectionRows,
} from "../../clients/ui/src/overlays/palette.ts";

function registryWith(ids: readonly { readonly id: string; readonly title: string; readonly needsArgs?: true }[]): CommandRegistry {
    const registry = new CommandRegistry();
    for (const entry of ids) {
        registry.register({ id: entry.id, title: entry.title, ...(entry.needsArgs ? { needsArgs: true as const } : {}), run() {} });
    }
    return registry;
}

function row(overrides: Partial<SessionRow> & { readonly id: string; readonly name: string }): SessionRow {
    return { workspace: "/Users/nash/Projects/vera", status: "idle", live: false, chat: false, ...overrides };
}

test("@core a prefix or word-start match outranks a scattered match", () => {
    const prefix = fuzzyMatch("set", "Settings");
    const wordStart = fuzzyMatch("sb", "Toggle Sidebar");
    const scattered = fuzzyMatch("cs", "accessories");
    expect(prefix).toBeDefined();
    expect(wordStart).toBeDefined();
    expect(scattered).toBeDefined();
    expect(prefix!.score).toBeGreaterThan(wordStart!.score);
    expect(wordStart!.score).toBeGreaterThan(scattered!.score);
    expect(fuzzyMatch("xyz", "Settings")).toBeUndefined();

    const items = buildCommandItems(
        registryWith([
            { id: "session.compact", title: "Session Compact" },
            { id: "go.settings", title: "Settings" },
        ]).list(),
        "darwin",
    );
    const ranked = rankItems(items, "set");
    expect(ranked[0]?.item.id).toBe("go.settings");
    expect(ranked[0]?.indices).toEqual([0, 1, 2]);
});

test("@core command entries leave out commands that need arguments and the palette itself", () => {
    const registry = registryWith([
        { id: "go.newChat", title: "New Chat" },
        { id: "session.open", title: "Open Session", needsArgs: true },
        { id: "palette.commands", title: "Command Palette" },
        { id: "palette.sessions", title: "Go to Session" },
        { id: "layout.toggleSidebar", title: "Toggle Sidebar" },
    ]);
    const items = buildCommandItems(registry.list(), "darwin");
    expect(items.map((item) => item.id)).toEqual(["go.newChat", "layout.toggleSidebar", "palette.sessions"]);
    const sidebar = items.find((item) => item.id === "layout.toggleSidebar");
    expect(sidebar?.keys).toEqual(["⌘", "B"]);
    expect(items.find((item) => item.id === "go.newChat")?.keys).toEqual(["⌘", "N"]);
});

test("@core theme commands appear only in a nonblank search without affecting execution", () => {
    const registry = new CommandRegistry();
    const applied: string[] = [];
    const imported = parseImportedSummary({ slug: "crow.night", name: "Crow Night", type: "dark", source: "Crow" });
    expect(imported).toBeDefined();
    registerThemeCommands(registry, (choice) => applied.push(choice), [imported!]);
    registry.register({ id: "theme.choose", title: "Choose Theme", run() {} });
    registry.register({ id: "import.theme", title: "Import Theme", run() {} });
    const items = buildCommandItems(registry.list(), "darwin");
    for (const query of ["", "  \t "]) {
        expect(rankItems(items, query).map(({ item }) => item.id)).toEqual(["theme.choose", "import.theme"]);
    }
    expect(rankItems(items, "theme").map(({ item }) => item.id)).toEqual(["theme.choose", "import.theme"]);
    const dark = rankItems(items, "dark").find(({ item }) => item.id === "theme.dark");
    expect(dark?.indices).toEqual([7, 8, 9, 10]);
    const onyx = rankItems(items, "onx").find(({ item }) => item.id === "theme.onyx");
    expect(onyx?.indices).toEqual([7, 8, 10]);
    const crow = rankItems(items, "crow night").find(({ item }) => item.id === "theme.imported.crow.night");
    expect(crow?.indices).toEqual([7, 8, 9, 10, 12, 13, 14, 15, 16]);
    expect(labelSegments(crow!.item.label, crow!.indices).filter((segment) => segment.hit).map((segment) => segment.text)).toEqual(["Crow", "Night"]);
    expect(registry.execute("theme.dark")).toBe(true);
    expect(registry.execute("theme.imported.crow.night")).toBe(true);
    expect(applied).toEqual(["dark", "imported:crow.night"]);
});

test("palette search text highlights the name when it repeats the title prefix", () => {
    const registry = new CommandRegistry();
    registry.register({ id: "example", title: "Theme: Theme", paletteSearchText: "Theme", run() {} });
    const [result] = rankItems(buildCommandItems(registry.list(), "darwin"), "theme");
    expect(result?.indices).toEqual([7, 8, 9, 10, 11]);
    expect(labelSegments(result!.item.label, result!.indices)).toEqual([
        { text: "Theme: ", hit: false },
        { text: "Theme", hit: true },
    ]);
});

test("command groups follow the id prefix and sort by group, then title", () => {
    expect(commandGroup("go.back")).toBe("Go");
    expect(commandGroup("page.usage")).toBe("Go");
    expect(commandGroup("page.openBrowser")).toBe("Go");
    expect(commandGroup("page.extension.%2Fx%2Fvera.artifacts%2Fartifacts")).toBe("Go");
    expect(commandGroup("page.reload")).toBe("Window");
    expect(commandGroup("layout.togglePanel")).toBe("Window");
    expect(commandGroup("view.open")).toBe("Window");
    expect(commandGroup("container.focus")).toBe("Window");
    expect(commandGroup("session.compact")).toBe("Session");
    expect(commandGroup("theme.dark")).toBe("Theme");
    expect(commandGroup("help.shortcuts")).toBe("Help");
    expect(commandGroup("chat.help")).toBe("Help");
    expect(commandGroup("palette.sessions")).toBe("Help");
    expect(commandGroup("extension.run")).toBe("Other");

    const items = buildCommandItems(
        registryWith([
            { id: "theme.dark", title: "Dark" },
            { id: "go.settings", title: "Settings" },
            { id: "go.back", title: "Back" },
            { id: "misc.thing", title: "Thing" },
        ]).list(),
        "linux",
    );
    expect(items.map((item) => item.group)).toEqual(["Go", "Go", "Theme", "Other"]);
    expect(items.map((item) => item.label)).toEqual(["Back", "Settings", "Dark", "Thing"]);
    expect(sectionRows(rankItems(items, "")).map((section) => section.title)).toEqual(["Go", "Theme", "Other"]);
});

test("@core a theme search leads with Choose Theme above both VS Code imports", () => {
    const items = buildCommandItems(registryWith([
        { id: "vera.vscode-theme-import.import", title: "Theme: Import VS Code Theme…" },
        { id: "vera.vscode-theme-import.installed", title: "Theme: Import Theme Installed in VS Code…" },
        { id: "theme.choose", title: "Choose Theme" },
    ]).list(), "darwin");
    for (const query of ["theme", " THEME ", "them"]) {
        const ids = rankItems(items, query).map((entry) => entry.item.id);
        expect(ids[0]).toBe("theme.choose");
        for (const id of ["vera.vscode-theme-import.import", "vera.vscode-theme-import.installed"]) {
            expect(ids.indexOf(id)).toBeGreaterThan(0);
        }
    }
});

test("@core other searches keep their fuzzy order", () => {
    const items = buildCommandItems(registryWith([
        { id: "theme.choose", title: "Choose Theme" },
        { id: "misc.choose", title: "Choose" },
        { id: "go.settings", title: "Settings" },
    ]).list(), "darwin");
    for (const [query, first] of [["choose", "misc.choose"], ["settings", "go.settings"]] as const) {
        expect(rankItems(items, query)[0]?.item.id).toBe(first);
    }
    expect(rankItems(items, "").map((entry) => entry.item.id)).toEqual(["go.settings", "theme.choose", "misc.choose"]);
});

test("@core interleaved palette groups number entries in screen order", () => {
    const items = buildCommandItems(registryWith([
        { id: "theme.light", title: "Theme: Light" },
        { id: "import.theme", title: "A Theme Import" },
        { id: "theme.pick", title: "Choose Theme" },
    ]).list(), "darwin");
    const ranked = rankItems(items, "theme");
    expect(ranked.map((entry) => entry.item.id)).toEqual(["theme.light", "import.theme", "theme.pick"]);
    const sections = sectionRows(ranked);
    expect(sections.map((section) => section.title)).toEqual(["Theme", "Other"]);
    expect(sections.flatMap((section) => section.entries).map((entry) => [entry.ranked.item.id, entry.index])).toEqual([
        ["theme.light", 0],
        ["theme.pick", 1],
        ["import.theme", 2],
    ]);
    expect(sections[0]?.entries[0]?.index).toBe(0);
    expect(sections[0]?.entries[0]?.ranked).toBe(ranked[0]);
});

test("session palette indexes preserve unsectioned ranked order", () => {
    const ranked = rankItems(buildSessionItems([
        row({ id: "a1", name: "Review notes" }),
        row({ id: "b2", name: "Review" }),
    ], 0), "review");
    const sections = sectionRows(ranked);
    expect(sections).toEqual([{
        title: "",
        entries: ranked.map((entry, index) => ({ ranked: entry, index })),
    }]);
    expect(sectionRows([])).toEqual([]);
});

test("a chat entry says Chat, not its internal folder", () => {
    const [item] = buildSessionItems([row({ id: "c1", name: "Ask crow", workspace: "/h/runtime/sessions/c1.jsonl.files", chat: true })], 0);
    expect(item?.detail).toBe("Chat");
    expect(item?.fields).toEqual(["Ask crow", "Chat"]);
});

test("session entries carry the name, folder, age and a dot only while working or waiting", () => {
    const now = 1_700_000_000_000;
    const items = buildSessionItems(
        [
            row({ id: "a1", name: "Fix the parser", updatedAt: now - 5 * 60_000, status: "working" }),
            row({ id: "b2", name: "Review notes", workspace: "/Users/nash/Projects/other", updatedAt: now - 2 * 3_600_000, status: "waiting" }),
            row({ id: "c3", name: "Done thing", workspace: "", status: "completed" }),
        ],
        now,
    );
    expect(items[0]).toMatchObject({ id: "a1", label: "Fix the parser", detail: "vera", age: "5m", status: "working" });
    expect(items[1]).toMatchObject({ id: "b2", detail: "other", age: "2h", status: "waiting" });
    expect(items[2]?.status).toBeUndefined();
    expect(items[2]?.detail).toBe("No folder");

    const matches = rankItems(items, "other");
    expect(matches.map((entry) => entry.item.id)).toEqual(["b2"]);
    expect(rankItems(items, "vera").map((entry) => entry.item.id)).toEqual(["a1"]);
});

test("@core results are capped at fifty, with and without a query", () => {
    const registry = registryWith(
        Array.from({ length: 80 }, (_, index) => ({ id: `misc.command${index}`, title: `Command ${index}` })),
    );
    const items = buildCommandItems(registry.list(), "darwin");
    expect(PALETTE_LIMIT).toBe(50);
    expect(rankItems(items, "").length).toBe(50);
    expect(rankItems(items, "command").length).toBe(50);
    expect(rankItems(items, "command 7").map((entry) => entry.item.label)[0]).toBe("Command 7");
});

test("label segments split matched and unmatched runs", () => {
    expect(labelSegments("Settings", [0, 1, 2])).toEqual([
        { text: "Set", hit: true },
        { text: "tings", hit: false },
    ]);
    expect(labelSegments("Back", [])).toEqual([{ text: "Back", hit: false }]);
});
