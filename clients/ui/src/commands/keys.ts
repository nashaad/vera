// Every key the desktop answers, in one table: the shell binds the native ones, and the
// shortcuts sheet and Settings > Keyboard list all of them.

import { PANE_KINDS, paneKindCommand, type PaneKind } from "../registry/core.ts";

export interface NativeShortcut {
    readonly command: string;
    readonly label: string;
    // Electron accelerator syntax, also used to draw the key on each platform.
    readonly accelerator: string;
    // The physical key, as KeyboardEvent.code names it.
    readonly code: string;
    readonly alt: boolean;
    readonly shift: boolean;
}

export const BROWSER_HISTORY_COMMAND = "browser.history";

export const LAYOUT_SHORTCUTS = [
    { command: "layout.toggleSidebar", label: "Toggle Sidebar", accelerator: "CmdOrCtrl+B", code: "KeyB", alt: false, shift: false },
    { command: "layout.toggleRightPane", label: "Toggle Right Pane", accelerator: "CmdOrCtrl+Alt+B", code: "KeyB", alt: true, shift: false },
    { command: "layout.togglePanel", label: "Toggle Panel", accelerator: "CmdOrCtrl+J", code: "KeyJ", alt: false, shift: false },
    { command: "layout.closeTab", label: "Close Tab", accelerator: "CmdOrCtrl+W", code: "KeyW", alt: false, shift: false },
    { command: "layout.previousTab", label: "Previous Tab", accelerator: "CmdOrCtrl+[", code: "BracketLeft", alt: false, shift: false },
    { command: "layout.nextTab", label: "Next Tab", accelerator: "CmdOrCtrl+]", code: "BracketRight", alt: false, shift: false },
    { command: "layout.reopenTab", label: "Reopen Closed Tab", accelerator: "CmdOrCtrl+Shift+T", code: "KeyT", alt: false, shift: true },
    { command: BROWSER_HISTORY_COMMAND, label: "Show Browser History", accelerator: "CmdOrCtrl+Shift+Delete", code: "Delete", alt: false, shift: true },
] as const satisfies readonly NativeShortcut[];

// The shortcuts the right pane's kinds declare, each showing that kind's most recent tab.
export function paneShortcuts(kinds: readonly PaneKind[]): readonly NativeShortcut[] {
    return kinds.flatMap((kind): NativeShortcut[] => {
        const keys = kind.shortcut;
        if (keys === undefined) return [];
        const alt = keys.alt === true;
        const shift = keys.shift === true;
        return [{
            command: paneKindCommand(kind.id),
            label: `Show ${kind.title}`,
            accelerator: `CmdOrCtrl+${alt ? "Alt+" : ""}${shift ? "Shift+" : ""}${keys.key}`,
            code: `Key${keys.key}`,
            alt,
            shift,
        }];
    });
}

export const PANE_SHORTCUTS: readonly NativeShortcut[] = paneShortcuts(PANE_KINDS);

export const GO_SHORTCUTS = [
    { command: "go.newChat", label: "New Chat", accelerator: "CmdOrCtrl+N", code: "KeyN", alt: false, shift: false },
    { command: "go.back", label: "Back", accelerator: "CmdOrCtrl+Shift+[", code: "BracketLeft", alt: false, shift: true },
    { command: "go.forward", label: "Forward", accelerator: "CmdOrCtrl+Shift+]", code: "BracketRight", alt: false, shift: true },
    { command: "go.search", label: "Search", accelerator: "CmdOrCtrl+Shift+F", code: "KeyF", alt: false, shift: true },
    { command: "go.settings", label: "Settings", accelerator: "CmdOrCtrl+,", code: "Comma", alt: false, shift: false },
] as const satisfies readonly NativeShortcut[];

// macOS-only Control chords matching VS Code history navigation (Ctrl+- conflicts with Zoom Out elsewhere).
export const MAC_CTRL_SHORTCUTS = [
    { command: "go.back", label: "Back", accelerator: "Ctrl+-", code: "Minus", alt: false, shift: false },
    { command: "go.forward", label: "Forward", accelerator: "Ctrl+Shift+-", code: "Minus", alt: false, shift: true },
] as const satisfies readonly NativeShortcut[];

export const SESSION_SHORTCUTS: readonly NativeShortcut[] = Array.from({ length: 9 }, (_, index) => {
    const slot = index + 1;
    return {
        command: `go.session.${slot}`,
        label: `Open Session ${slot}`,
        accelerator: `CmdOrCtrl+${slot}`,
        code: `Digit${slot}`,
        alt: false,
        shift: false,
    };
});

export const HELP_SHORTCUTS = [
    { command: "palette.commands", label: "Command Palette…", accelerator: "CmdOrCtrl+K", code: "KeyK", alt: false, shift: false },
    { command: "palette.sessions", label: "Go to Session…", accelerator: "CmdOrCtrl+P", code: "KeyP", alt: false, shift: false },
    { command: "help.shortcuts", label: "Keyboard Shortcuts", accelerator: "CmdOrCtrl+/", code: "Slash", alt: false, shift: false },
] as const satisfies readonly NativeShortcut[];

export const FIND_SHORTCUT = { command: "window.find", label: "Find", accelerator: "CmdOrCtrl+F", code: "KeyF", alt: false, shift: false } as const satisfies NativeShortcut;
export const FIND_CLOSE_COMMAND = "window.find.close";
// A menu command with no accelerator: CmdOrCtrl+F is contextual, this always starts window Find.
export const FIND_IN_WINDOW_COMMAND = "window.find.inWindow";
// Emitted by the shell when the focused Files editor owns CmdOrCtrl+F.
export const FILES_FIND_COMMAND = "files.find";
// Emitted by the shell when the focused Files editor owns CmdOrCtrl+S.
export const FILES_SAVE_COMMAND = "files.save";

export const SAVE_SHORTCUT = { command: FILES_SAVE_COMMAND, label: "Save File", accelerator: "CmdOrCtrl+S", code: "KeyS", alt: false, shift: false } as const satisfies NativeShortcut;

export const RELOAD_SHORTCUT = { command: "page.reload", label: "Reload Page", accelerator: "CmdOrCtrl+R", code: "KeyR", alt: false, shift: false } as const satisfies NativeShortcut;

// Bound in the shell with no menu item of their own.
export const EXTRA_SHORTCUTS = [
    { ...RELOAD_SHORTCUT, accelerator: "CmdOrCtrl+Shift+R", shift: true },
    { command: BROWSER_HISTORY_COMMAND, label: "Show Browser History", accelerator: "CmdOrCtrl+Shift+Delete", code: "Backspace", alt: false, shift: true },
    { command: "palette.commands", label: "Command Palette…", accelerator: "CmdOrCtrl+Shift+P", code: "KeyP", alt: false, shift: true },
] as const satisfies readonly NativeShortcut[];

export const NATIVE_SHORTCUTS: readonly NativeShortcut[] = [
    ...LAYOUT_SHORTCUTS,
    FIND_SHORTCUT,
    SAVE_SHORTCUT,
    RELOAD_SHORTCUT,
    ...PANE_SHORTCUTS,
    ...GO_SHORTCUTS,
    ...HELP_SHORTCUTS,
    ...EXTRA_SHORTCUTS,
];

// Keys a part of the page answers while it has focus; the shell does not bind them.
export interface PageKey {
    readonly keys: string;
    readonly label: string;
    readonly where: string;
}

export const PAGE_KEYS: readonly PageKey[] = [
    { keys: "Enter", label: "Send the message", where: "Composer" },
    { keys: "Shift+Enter", label: "New line", where: "Composer" },
    { keys: "Enter", label: "Stop the turn, or send the queue, when the composer is empty", where: "Composer" },
    { keys: "Escape", label: "Send the next queued message now", where: "Composer" },
    { keys: "ArrowUp", label: "Take back a held message to edit", where: "Composer" },
    { keys: "Enter", label: "Run the highlighted slash command", where: "Slash menu" },
    { keys: "Tab", label: "Complete the slash command name", where: "Slash menu" },
    { keys: "Escape", label: "Close the slash menu", where: "Slash menu" },
    { keys: "1 to 5", label: "Pick an available approval answer", where: "Approval card" },
    { keys: "Escape", label: "Don't allow", where: "Approval card" },
    { keys: "1 to 9", label: "Pick an answer", where: "Question card" },
    { keys: "1 to 9", label: "Pick a favorite model", where: "Model menu" },
    { keys: "ArrowUp ArrowDown", label: "Move through a list", where: "Menus and lists" },
    { keys: "Escape", label: "Close", where: "Sheets and menus" },
];

const MAC_SYMBOLS: Readonly<Record<string, string>> = {
    CmdOrCtrl: "⌘",
    Alt: "⌥",
    Shift: "⇧",
    Ctrl: "⌃",
};

const OTHER_NAMES: Readonly<Record<string, string>> = {
    CmdOrCtrl: "Ctrl",
    Alt: "Alt",
    Shift: "Shift",
    Ctrl: "Ctrl",
};

// The keys of an accelerator as a person reads them: ["⌘", "K"] on macOS, ["Ctrl", "K"] elsewhere.
export function acceleratorKeys(accelerator: string, platform: string): readonly string[] {
    const names = platform === "darwin" ? MAC_SYMBOLS : OTHER_NAMES;
    const parts = accelerator.split("+").map((part) => names[part] ?? part);
    if (platform !== "darwin") return parts;
    // macOS reads Shift before Command, as its menus draw them.
    return [...parts].sort((left, right) => macOrder(left) - macOrder(right));
}

function macOrder(symbol: string): number {
    const order = ["⌃", "⌥", "⇧", "⌘"].indexOf(symbol);
    return order === -1 ? 4 : order;
}

export interface ShortcutRow {
    readonly label: string;
    // Each chord is one way to press it, as key caps; more than one chord means alternatives.
    readonly chords: readonly (readonly string[])[];
}

export interface ShortcutGroup {
    readonly title: string;
    readonly rows: readonly ShortcutRow[];
}

const ARROWS: Readonly<Record<string, string>> = { ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→" };

function nativeRows(shortcuts: readonly NativeShortcut[], platform: string): readonly ShortcutRow[] {
    const all = platform === "darwin" ? [...NATIVE_SHORTCUTS, ...MAC_CTRL_SHORTCUTS] : NATIVE_SHORTCUTS;
    return shortcuts.map((shortcut) => ({
        label: shortcut.label.replace(/…$/, ""),
        chords: [...new Set(all
            .filter((other) => other.command === shortcut.command)
            .map((other) => other.accelerator))]
            .map((accelerator) => acceleratorKeys(accelerator, platform)),
    }));
}

// Every key this window answers, grouped for the shortcuts sheet and Settings > Keyboard.
export function shortcutGroups(platform: string): readonly ShortcutGroup[] {
    const pageRows = new Map<string, ShortcutRow[]>();
    for (const key of PAGE_KEYS) {
        const caps = key.keys.split(" ").map((part) => ARROWS[part] ?? part).join(" ");
        const rows = pageRows.get(key.where) ?? [];
        rows.push({ label: key.label, chords: [[caps]] });
        pageRows.set(key.where, rows);
    }
    return [
        { title: "Window", rows: nativeRows([...LAYOUT_SHORTCUTS, FIND_SHORTCUT, SAVE_SHORTCUT, RELOAD_SHORTCUT, ...PANE_SHORTCUTS], platform) },
        {
            title: "Go",
            rows: [
                ...nativeRows(GO_SHORTCUTS, platform),
                ...SESSION_SHORTCUTS.map((shortcut) => ({
                    label: shortcut.label,
                    chords: [acceleratorKeys(shortcut.accelerator, platform)],
                })),
            ],
        },
        { title: "Help", rows: nativeRows(HELP_SHORTCUTS, platform) },
        ...[...pageRows].map(([title, rows]) => ({ title, rows })),
    ];
}

// Every word of the query must appear in a row's label. Groups left with no rows are dropped.
export function filterShortcutGroups(groups: readonly ShortcutGroup[], query: string): readonly ShortcutGroup[] {
    const words = query.trim().toLowerCase().split(/\s+/).filter((word) => word.length > 0);
    if (words.length === 0) return groups;
    const result: ShortcutGroup[] = [];
    for (const group of groups) {
        const rows = group.rows.filter((row) => matchesEveryWord(row, words));
        if (rows.length > 0) result.push({ title: group.title, rows });
    }
    return result;
}

function matchesEveryWord(row: ShortcutRow, words: readonly string[]): boolean {
    const label = row.label.toLowerCase();
    return words.every((word) => label.includes(word));
}
