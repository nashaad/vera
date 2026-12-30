import { MAC_CTRL_SHORTCUTS, NATIVE_SHORTCUTS, type NativeShortcut } from "../../ui/src/commands/keys.ts";

export { FIND_SHORTCUT, GO_SHORTCUTS, HELP_SHORTCUTS, LAYOUT_SHORTCUTS, SESSION_SHORTCUTS } from "../../ui/src/commands/keys.ts";

export interface ShortcutInput {
    readonly type: string;
    readonly code: string;
    readonly alt: boolean;
    readonly shift: boolean;
    readonly control: boolean;
    readonly meta: boolean;
    readonly isAutoRepeat: boolean;
}

// Cmd on macOS, Ctrl elsewhere: the key whose hold shows the sidebar's shortcut numbers.
export function isPrimaryModifierKey(key: string, platform: string): boolean {
    return key === (platform === "darwin" ? "Meta" : "Control");
}

// Matches by physical key: Option+B types a different character on macOS.
export function shortcutCommand(
    input: ShortcutInput,
    platform: string,
    shortcuts: readonly NativeShortcut[] = NATIVE_SHORTCUTS,
): string | undefined {
    if (input.type !== "keyDown" || input.isAutoRepeat) return undefined;
    if (platform === "darwin" && input.control && !input.meta) {
        return MAC_CTRL_SHORTCUTS.find((shortcut) =>
            shortcut.code === input.code && shortcut.alt === input.alt && shortcut.shift === input.shift)?.command;
    }
    const modifier = platform === "darwin" ? input.meta && !input.control : input.control && !input.meta;
    if (!modifier) return undefined;
    return shortcuts.find((shortcut) =>
        shortcut.code === input.code && shortcut.alt === input.alt && shortcut.shift === input.shift)?.command;
}
