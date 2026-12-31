import { expect, test } from "bun:test";

import { buildMenuTemplate } from "../../clients/desktop/src/app-menu.ts";
import { THEME_COMMANDS, importedThemeCommand } from "../../clients/ui/src/commands/theme-commands.ts";
import type { DesktopMenuItem } from "../../clients/ui/src/protocol/extensions.ts";
import { THEME_LABELS } from "../../clients/ui/src/theme/registry.ts";
import { THEME_NAMES, importedThemeId, type ThemeChoice } from "../../clients/ui/src/theme/tokens.ts";
import { GO_SHORTCUTS, LAYOUT_SHORTCUTS, shortcutCommand, type ShortcutInput } from "../../clients/desktop/src/shortcuts.ts";
import { NATIVE_SHORTCUTS, acceleratorKeys, shortcutGroups } from "../../clients/ui/src/commands/keys.ts";

function key(code: string, overrides: Partial<ShortcutInput> = {}): ShortcutInput {
    return {
        type: "keyDown",
        code,
        alt: false,
        shift: false,
        control: false,
        meta: false,
        isAutoRepeat: false,
        ...overrides,
    };
}

test("@core the three toggles are bound directly on the platform modifier", () => {
    expect(shortcutCommand(key("KeyB", { meta: true }), "darwin")).toBe("layout.toggleSidebar");
    expect(shortcutCommand(key("KeyJ", { meta: true }), "darwin")).toBe("layout.togglePanel");
    expect(shortcutCommand(key("KeyB", { meta: true, alt: true }), "darwin")).toBe("layout.toggleRightPane");
    expect(shortcutCommand(key("KeyB", { control: true }), "linux")).toBe("layout.toggleSidebar");
    expect(shortcutCommand(key("KeyB", { control: true, alt: true }), "win32")).toBe("layout.toggleRightPane");
});

test("@core reload shortcuts dispatch only the page command", () => {
    for (const platform of ["darwin", "linux"]) {
        for (const shift of [false, true]) {
            const modifier = platform === "darwin" ? { meta: true } : { control: true };
            expect(shortcutCommand(key("KeyR", { ...modifier, shift }), platform)).toBe("page.reload");
        }
    }
    const commands: string[] = [];
    const view = buildMenuTemplate("darwin", (id) => commands.push(id)).find((entry) => entry.label === "View");
    const items = Array.isArray(view?.submenu) ? view.submenu : [];
    expect(items.some((entry) => entry.role === "reload" || entry.role === "forceReload")).toBe(false);
    const reload = items.find((entry) => entry.id === "page.reload");
    expect(reload?.accelerator).toBe("CmdOrCtrl+R");
    (reload?.click as () => void)();
    expect(commands).toEqual(["page.reload"]);
});

test("find shortcut uses only the platform modifier", () => {
    for (const platform of ["darwin", "linux", "win32"]) {
        const modifier = platform === "darwin" ? { meta: true } : { control: true };
        const other = platform === "darwin" ? { control: true } : { meta: true };
        expect(shortcutCommand(key("KeyF", modifier), platform)).toBe("window.find");
        expect(shortcutCommand(key("KeyF", other), platform)).toBeUndefined();
        expect(shortcutCommand(key("KeyF", { ...modifier, ...other }), platform)).toBeUndefined();
        expect(shortcutCommand(key("KeyF", { ...modifier, alt: true }), platform)).toBeUndefined();
        expect(shortcutCommand(key("KeyF", { ...modifier, shift: true }), platform)).toBe("go.search");
        expect(shortcutCommand(key("KeyF", { ...modifier, isAutoRepeat: true }), platform)).toBeUndefined();
        expect(shortcutCommand(key("KeyF", { ...modifier, type: "keyUp" }), platform)).toBeUndefined();
    }
});

test("@core Search uses the shifted platform shortcut on every desktop platform", () => {
    expect(NATIVE_SHORTCUTS.filter((shortcut) => shortcut.code === "KeyF" && !shortcut.alt && shortcut.shift)
        .map((shortcut) => shortcut.command)).toEqual(["go.search"]);
    for (const platform of ["darwin", "linux", "win32"]) {
        const modifier = platform === "darwin" ? { meta: true } : { control: true };
        const other = platform === "darwin" ? { control: true } : { meta: true };
        expect(shortcutCommand(key("KeyF", modifier), platform)).toBe("window.find");
        expect(shortcutCommand(key("KeyF", { ...modifier, shift: true }), platform)).toBe("go.search");
        expect(shortcutCommand(key("KeyF", { ...other, shift: true }), platform)).toBeUndefined();
        expect(shortcutCommand(key("KeyF", { ...modifier, ...other, shift: true }), platform)).toBeUndefined();
        expect(shortcutCommand(key("KeyF", { ...modifier, shift: true, alt: true }), platform)).toBeUndefined();
        expect(shortcutCommand(key("KeyF", { ...modifier, shift: true, isAutoRepeat: true }), platform)).toBeUndefined();
        expect(shortcutCommand(key("KeyF", { ...modifier, shift: true, type: "keyUp" }), platform)).toBeUndefined();
    }
});

test("Search appears in Go shortcut groups", () => {
    for (const [platform, chord] of [["darwin", ["⇧", "⌘", "F"]], ["linux", ["Ctrl", "Shift", "F"]], ["win32", ["Ctrl", "Shift", "F"]]] as const) {
        const go = shortcutGroups(platform).find((group) => group.title === "Go");
        expect(go?.rows.filter((row) => row.label === "Search")).toEqual([{ label: "Search", chords: [chord] }]);
    }
});

test("find shortcut appears in window shortcut groups", () => {
    for (const [platform, chord] of [["darwin", ["⌘", "F"]], ["linux", ["Ctrl", "F"]], ["win32", ["Ctrl", "F"]]] as const) {
        const window = shortcutGroups(platform).find((group) => group.title === "Window");
        expect(window?.rows.filter((row) => row.label === "Find")).toEqual([{ label: "Find", chords: [chord] }]);
    }
});

test("save shortcut appears in window shortcut groups", () => {
    for (const [platform, chord] of [["darwin", ["⌘", "S"]], ["linux", ["Ctrl", "S"]], ["win32", ["Ctrl", "S"]]] as const) {
        const window = shortcutGroups(platform).find((group) => group.title === "Window");
        expect(window?.rows.filter((row) => row.label === "Save File")).toEqual([{ label: "Save File", chords: [chord] }]);
    }
});

test("@core Cmd+S saves the focused Files editor on the platform modifier", () => {
    for (const platform of ["darwin", "linux", "win32"]) {
        const modifier = platform === "darwin" ? { meta: true } : { control: true };
        const other = platform === "darwin" ? { control: true } : { meta: true };
        expect(shortcutCommand(key("KeyS", modifier), platform)).toBe("files.save");
        expect(shortcutCommand(key("KeyS", other), platform)).toBeUndefined();
        expect(shortcutCommand(key("KeyS", { ...modifier, shift: true }), platform)).toBeUndefined();
        expect(shortcutCommand(key("KeyS", { ...modifier, alt: true }), platform)).toBeUndefined();
        expect(shortcutCommand(key("KeyS", { ...modifier, isAutoRepeat: true }), platform)).toBeUndefined();
        expect(shortcutCommand(key("KeyS", { ...modifier, type: "keyUp" }), platform)).toBeUndefined();
    }
});

test("find Edit menu dispatch preserves native editing roles", () => {
    for (const platform of ["darwin", "linux", "win32"]) {
        const commands: string[] = [];
        const edit = buildMenuTemplate(platform, (id) => commands.push(id)).find((entry) => entry.label === "Edit");
        if (!Array.isArray(edit?.submenu)) throw new Error("There is no Edit menu.");
        expect(edit.submenu.flatMap((entry) => entry.role ? [entry.role] : [])).toEqual(platform === "darwin"
            ? ["undo", "redo", "cut", "copy", "paste", "pasteAndMatchStyle", "delete", "selectAll"]
            : ["undo", "redo", "cut", "copy", "paste", "delete", "selectAll"]);
        if (platform === "darwin") {
            const substitutions = edit.submenu.find((entry) => entry.label === "Substitutions");
            const speech = edit.submenu.find((entry) => entry.label === "Speech");
            expect(Array.isArray(substitutions?.submenu) && substitutions.submenu.map((entry) => entry.role).filter(Boolean)).toEqual(["showSubstitutions", "toggleSmartQuotes", "toggleSmartDashes", "toggleTextReplacement"]);
            expect(Array.isArray(speech?.submenu) && speech.submenu.map((entry) => entry.role)).toEqual(["startSpeaking", "stopSpeaking"]);
        }
        const find = edit.submenu.find((entry) => entry.id === "window.find");
        expect(find?.accelerator).toBe("CmdOrCtrl+F");
        (find?.click as () => void)();
        expect(commands).toEqual(["window.find"]);
    }
});

test("history opens on the platform modifier, Shift and Delete", () => {
    expect(shortcutCommand(key("Delete", { meta: true, shift: true }), "darwin")).toBe("browser.history");
    expect(shortcutCommand(key("Backspace", { meta: true, shift: true }), "darwin")).toBe("browser.history");
    expect(shortcutCommand(key("Delete", { control: true, shift: true }), "linux")).toBe("browser.history");
    expect(shortcutCommand(key("Backspace", { control: true, shift: true }), "win32")).toBe("browser.history");
    expect(shortcutCommand(key("Delete", { meta: true }), "darwin")).toBeUndefined();
    expect(shortcutCommand(key("Delete", { meta: true, shift: true, alt: true }), "darwin")).toBeUndefined();
    expect(shortcutCommand(key("Delete", { meta: true, shift: true, isAutoRepeat: true }), "darwin")).toBeUndefined();
    expect(shortcutCommand(key("Delete", { meta: true, shift: true, type: "keyUp" }), "darwin")).toBeUndefined();
    const run: string[] = [];
    const template = buildMenuTemplate("darwin", (id) => run.push(id));
    const view = template.find((entry) => entry.label === "View");
    const items = Array.isArray(view?.submenu) ? view.submenu : [];
    const history = items.find((entry) => entry.id === "browser.history");
    expect(history?.accelerator).toBe("CmdOrCtrl+Shift+Delete");
    (history?.click as () => void)();
    expect(run).toEqual(["browser.history"]);
    const matches: string[] = [];
    const walk = (entries: readonly { id?: string; accelerator?: unknown; submenu?: unknown }[]): void => {
        for (const entry of entries) {
            if (entry.accelerator === "CmdOrCtrl+Shift+Delete") matches.push(entry.id ?? "");
            if (Array.isArray(entry.submenu)) walk(entry.submenu);
        }
    };
    walk(template);
    expect(matches).toEqual(["browser.history"]);
});

test("@core Cmd+W closes the shown tab and never reaches the window", () => {
    expect(shortcutCommand(key("KeyW", { meta: true }), "darwin")).toBe("layout.closeTab");
    expect(shortcutCommand(key("KeyW", { control: true }), "linux")).toBe("layout.closeTab");
    const view = buildMenuTemplate("darwin", () => undefined).find((entry) => entry.label === "View");
    const items = Array.isArray(view?.submenu) ? view.submenu : [];
    expect(items.find((entry) => entry.id === "layout.closeTab")?.accelerator).toBe("CmdOrCtrl+W");
});

test("@core page shortcuts open New Chat and Settings and walk back and forward", () => {
    expect(shortcutCommand(key("KeyN", { meta: true }), "darwin")).toBe("go.newChat");
    expect(shortcutCommand(key("BracketLeft", { meta: true, shift: true }), "darwin")).toBe("go.back");
    expect(shortcutCommand(key("BracketRight", { control: true, shift: true }), "linux")).toBe("go.forward");
    expect(shortcutCommand(key("Minus", { control: true }), "darwin")).toBe("go.back");
    expect(shortcutCommand(key("Minus", { control: true, shift: true }), "darwin")).toBe("go.forward");
    expect(shortcutCommand(key("Minus", { control: true }), "linux")).toBeUndefined();
    expect(shortcutCommand(key("BracketLeft", { meta: true }), "darwin")).toBe("layout.previousTab");
    expect(shortcutCommand(key("BracketRight", { control: true }), "linux")).toBe("layout.nextTab");
    expect(shortcutCommand(key("Comma", { meta: true }), "darwin")).toBe("go.settings");
    expect(shortcutCommand(key("KeyN", { meta: true, alt: true }), "darwin")).toBeUndefined();
});

test("the Go menu carries each page shortcut with its accelerator, and every page", () => {
    const run: string[] = [];
    const go = buildMenuTemplate("darwin", (id) => run.push(id)).find((entry) => entry.label === "Go");
    if (!Array.isArray(go?.submenu)) throw new Error("There is no Go menu.");
    const keyed = go.submenu.filter((entry) => entry.accelerator !== undefined);
    expect(keyed.map((entry) => [entry.id, entry.label, entry.accelerator])).toEqual(
        GO_SHORTCUTS.map((shortcut) => [shortcut.command, shortcut.label, shortcut.accelerator]),
    );
    for (const entry of go.submenu) if (entry.type !== "separator") (entry.click as () => void)();
    expect(run).toEqual(["go.newChat", "go.back", "go.forward", "go.search", "go.projects", "go.work", "go.customize", "go.devices", "go.settings", "go.tour", "go.coverage"]);
});

test("the other platform's modifier, extra modifiers, repeats and key releases do not trigger a toggle", () => {
    expect(shortcutCommand(key("KeyB", { control: true }), "darwin")).toBeUndefined();
    expect(shortcutCommand(key("KeyB", { meta: true }), "linux")).toBeUndefined();
    expect(shortcutCommand(key("KeyB", { meta: true, control: true }), "darwin")).toBeUndefined();
    expect(shortcutCommand(key("KeyB", { meta: true, shift: true }), "darwin")).toBeUndefined();
    expect(shortcutCommand(key("KeyB", { meta: true, isAutoRepeat: true }), "darwin")).toBeUndefined();
    expect(shortcutCommand(key("KeyB", { meta: true, type: "keyUp" }), "darwin")).toBeUndefined();
    expect(shortcutCommand(key("KeyB"), "darwin")).toBeUndefined();
    expect(shortcutCommand(key("KeyY", { meta: true }), "darwin")).toBeUndefined();
});

test("@core the palette opens on Cmd+K and Shift+Cmd+P, sessions on Cmd+P, and the key sheet on Cmd+/", () => {
    expect(shortcutCommand(key("KeyK", { meta: true }), "darwin")).toBe("palette.commands");
    expect(shortcutCommand(key("KeyP", { meta: true, shift: true }), "darwin")).toBe("palette.commands");
    expect(shortcutCommand(key("KeyP", { meta: true }), "darwin")).toBe("palette.sessions");
    expect(shortcutCommand(key("Slash", { control: true }), "linux")).toBe("help.shortcuts");
    expect(shortcutCommand(key("KeyK", { meta: true, shift: true }), "darwin")).toBeUndefined();
});

test("accelerators read as macOS symbols in menu order, and as words elsewhere", () => {
    expect(acceleratorKeys("CmdOrCtrl+Shift+P", "darwin")).toEqual(["⇧", "⌘", "P"]);
    expect(acceleratorKeys("CmdOrCtrl+Alt+B", "darwin")).toEqual(["⌥", "⌘", "B"]);
    expect(acceleratorKeys("CmdOrCtrl+Shift+P", "linux")).toEqual(["Ctrl", "Shift", "P"]);
});

test("the View menu opens the palette and the Help menu lists the keys", () => {
    const template = buildMenuTemplate("darwin", () => {});
    const view = template.find((entry) => entry.label === "View");
    const ids = Array.isArray(view?.submenu) ? view.submenu.map((entry) => entry.id) : [];
    expect(ids.slice(0, 2)).toEqual(["palette.commands", "palette.sessions"]);
    const help = template.find((entry) => entry.role === "help");
    const helpItems = Array.isArray(help?.submenu) ? help.submenu.filter((entry) => entry.type !== "separator") : [];
    expect(helpItems[1]?.accelerator).toBe("CmdOrCtrl+/");
    expect(helpItems.map((entry) => entry.id)).toEqual([
        "chat.help",
        "help.shortcuts",
        "help.diagnostics",
        "help.doctor",
        "help.extensions",
        "help.configure",
        "help.failures",
        "help.nudges",
    ]);
});

test("the View menu carries each toggle with its accelerator, plus Reset Layout", () => {
    const run: string[] = [];
    const template = buildMenuTemplate("darwin", (id) => run.push(id));
    const view = template.find((entry) => entry.label === "View");
    const submenu = view?.submenu;
    if (!Array.isArray(submenu)) throw new Error("The View menu has no items.");
    for (const shortcut of LAYOUT_SHORTCUTS) {
        const found = submenu.find((entry) => entry.id === shortcut.command);
        expect(found?.label).toBe(shortcut.label);
        expect(found?.accelerator).toBe(shortcut.accelerator);
        (found?.click as () => void)();
    }
    const reset = submenu.find((entry) => entry.id === "layout.reset");
    expect(reset?.label).toBe("Reset Layout");
    (reset?.click as () => void)();
    expect(run).toEqual([...LAYOUT_SHORTCUTS.map((shortcut) => shortcut.command), "layout.reset"]);
});

function themeMenuEntries(current?: ThemeChoice, imported: { slug: string; name: string }[] = [], run: (id: string) => void = () => {}, extensionItems: readonly DesktopMenuItem[] = []) {
    const template = buildMenuTemplate("darwin", run, current, imported, new Set(), extensionItems);
    const view = template.find((entry) => entry.label === "View");
    const submenu = Array.isArray(view?.submenu) ? view.submenu : [];
    const themeMenu = submenu.find((entry) => entry.label === "Theme");
    if (!Array.isArray(themeMenu?.submenu)) throw new Error("The View menu has no Theme submenu.");
    return themeMenu.submenu;
}

test("@core the View menu has a Theme submenu of radio items that run the theme commands", () => {
    const run: string[] = [];
    const items = themeMenuEntries(undefined, [], (id) => run.push(id)).filter((entry) => entry.type === "radio");
    expect(items.map((entry) => entry.label)).toEqual(THEME_NAMES.map((name) => THEME_LABELS[name]));
    expect(items.map((entry) => entry.id)).toEqual(THEME_NAMES.map((name) => THEME_COMMANDS[name]));
    expect(items.map((entry) => entry.checked)).toEqual(THEME_NAMES.map((name) => name === "dark"));
    const radios = (current: ThemeChoice) => themeMenuEntries(current).filter((entry) => entry.type === "radio").map((entry) => entry.checked);
    expect(radios("light")).toEqual(THEME_NAMES.map((name) => name === "light"));
    expect(radios("high-contrast")).toEqual(THEME_NAMES.map((name) => name === "high-contrast"));
    for (const item of items) (item.click as () => void)();
    expect(run).toEqual(THEME_NAMES.map((name) => THEME_COMMANDS[name]));
});

const THEME_IMPORT_COMMAND = "vera.vscode-theme-import.import";
const IMPORT_ITEM: DesktopMenuItem = { command: THEME_IMPORT_COMMAND, title: "Import VS Code Theme…" };

test("@core imported themes follow the built-in ones in the Theme submenu, then the commands an enabled extension lists", () => {
    const run: string[] = [];
    const imported = [{ slug: "pirate-crow", name: "Pirate & Crow" }, { slug: "crow-nest", name: "Crow Nest" }];
    const entries = themeMenuEntries(importedThemeId("crow-nest"), imported, (id) => run.push(id), [IMPORT_ITEM]);
    const radios = entries.filter((entry) => entry.type === "radio");
    expect(radios.map((entry) => entry.label)).toEqual([...THEME_NAMES.map((name) => THEME_LABELS[name]), "Pirate && Crow", "Crow Nest"]);
    expect(radios.map((entry) => entry.checked)).toEqual([...THEME_NAMES.map(() => false), false, true]);
    expect(radios.slice(THEME_NAMES.length).map((entry) => entry.id)).toEqual(imported.map((entry) => importedThemeCommand(entry.slug)));
    const last = entries[entries.length - 1];
    expect(last?.label).toBe("Import VS Code Theme…");
    expect(last?.id).toBe(THEME_IMPORT_COMMAND);
    for (const item of radios.slice(THEME_NAMES.length)) (item.click as () => void)();
    (last?.click as () => void)();
    expect(run).toEqual([...imported.map((entry) => importedThemeCommand(entry.slug)), THEME_IMPORT_COMMAND]);
});

test("@core the Theme submenu has no extension command while none is listed", () => {
    const entries = themeMenuEntries(undefined, [{ slug: "crow-nest", name: "Crow Nest" }]);
    expect(entries.some((entry) => entry.id === THEME_IMPORT_COMMAND || entry.label === "Import VS Code Theme…")).toBe(false);
    expect(entries[entries.length - 1]?.label).toBe("Crow Nest");
});

test("the menu has a File menu with Quit off macOS and the app menu on it", () => {
    expect(buildMenuTemplate("darwin", () => {})[0]).toEqual({ role: "appMenu" });
    expect(buildMenuTemplate("linux", () => {})[0]?.label).toBe("File");
});

test("shortcut groups merge a command's accelerators and list page keys by where they work", () => {
    const groups = shortcutGroups("darwin");
    const help = groups.find((group) => group.title === "Help");
    const palette = help?.rows.find((row) => row.label === "Command Palette");
    expect(palette?.chords).toEqual([["⌘", "K"], ["⇧", "⌘", "P"]]);
    const composer = groups.find((group) => group.title === "Composer");
    expect(composer?.rows.map((row) => row.chords[0]?.[0])).toContain("↑");
    expect(groups.map((group) => group.title).slice(0, 3)).toEqual(["Window", "Go", "Help"]);
});

test("approval shortcut sheet leaves numbered decisions to the visible rows", () => {
    const approval = shortcutGroups("darwin").find((group) => group.title === "Approval card");
    expect(approval?.rows).toEqual([
        { label: "Pick an available approval answer", chords: [["1 to 5"]] },
        { label: "Don't allow", chords: [["Escape"]] },
    ]);
});

test("@core the menu leaves out the commands the window hides and tidies the separators around them", () => {
    const hidden = new Set(["go.search", "go.work", "go.customize", "go.devices", "go.tour", "go.coverage", "help.diagnostics", "help.doctor", "help.configure", "help.failures", "help.nudges", "help.extensions", "layout.togglePanel"]);
    const template = buildMenuTemplate("darwin", () => {}, undefined, [], hidden);
    const ids: string[] = [];
    const walk = (items: readonly { id?: string; submenu?: unknown }[]): void => {
        for (const entry of items) {
            if (entry.id !== undefined) ids.push(entry.id);
            if (Array.isArray(entry.submenu)) walk(entry.submenu);
        }
    };
    walk(template);
    for (const id of hidden) expect(ids).not.toContain(id);
    expect(ids).toContain("go.newChat");
    expect(ids).toContain("go.settings");
    for (const label of ["Go", "View", "Help"]) {
        const menu = template.find((entry) => entry.label === label || entry.role === label.toLowerCase());
        if (!Array.isArray(menu?.submenu)) throw new Error(`There is no ${label} menu.`);
        const types = menu.submenu.map((entry) => entry.type);
        expect(types[0]).not.toBe("separator");
        expect(types[types.length - 1]).not.toBe("separator");
        types.forEach((type, index) => {
            if (type === "separator") expect(types[index - 1]).not.toBe("separator");
        });
    }
});

test("the menu with nothing hidden is the same as the one built before the window reports", () => {
    expect(JSON.stringify(buildMenuTemplate("darwin", () => {}, undefined, [], new Set()))).toBe(JSON.stringify(buildMenuTemplate("darwin", () => {})));
});
