import { SESSION_TAG_COLORS, type SessionTagColor } from "../protocol/session-tags.ts";
import type { SessionRow } from "../protocol/sessions.ts";
import type { MenuEntry } from "./menus.ts";
import { SESSION_ROW_COMMANDS, type SessionTarget } from "./session-window-commands.ts";

export const SESSION_ROW_COLOR = "sessions.rowColor";
export const SESSION_ROW_ICON = "sessions.rowIcon";
export const SESSION_ROW_SET_COLOR = "sessions.rowSetColor";

// The menu on a sidebar row. Close is offered only while the host runs the session,
// and Open Files Pane only while the window shows Files.
export function sessionRowMenu(row: SessionRow, pinned: boolean, files = true, archiveRoot = row, canPin = true, canTag = true, canDelete = true): readonly MenuEntry[] {
    const target: SessionTarget = { agentId: row.id, title: row.name, workspace: row.workspace, chat: row.chat, working: row.status === "working" };
    const item = (label: string, command: string): MenuEntry => ({ kind: "item", label, command, args: target });
    return [
        item("Rename…", SESSION_ROW_COMMANDS.rename),
        ...(canTag ? [item("Color", SESSION_ROW_COLOR), item("Change icon…", SESSION_ROW_ICON)] : []),
        ...(canPin ? [item(pinned ? "Unpin Session" : "Pin Session", SESSION_ROW_COMMANDS.togglePin)] : []),
        {
            kind: "item",
            label: archiveRoot.archived === true ? "Unarchive Session" : "Archive Session",
            command: SESSION_ROW_COMMANDS.toggleArchive,
            args: { ...target, agentId: archiveRoot.id, archived: archiveRoot.archived === true },
        },
        ...(files ? [item("Open Files Pane", SESSION_ROW_COMMANDS.openFiles)] : []),
        { kind: "separator" },
        item("Clone Session", SESSION_ROW_COMMANDS.clone),
        ...(row.live ? [item("Close Session", SESSION_ROW_COMMANDS.close)] : []),
        ...(canDelete ? [{ kind: "separator" as const }, item("Delete Session…", SESSION_ROW_COMMANDS.delete)] : []),
    ];
}

export function sessionRowColorMenu(color: SessionTagColor | undefined): readonly MenuEntry[] {
    return [
        { kind: "item", label: "None", command: SESSION_ROW_SET_COLOR, checked: color === undefined },
        ...SESSION_TAG_COLORS.map((value): MenuEntry => ({
            kind: "item",
            label: value[0]!.toUpperCase() + value.slice(1),
            command: SESSION_ROW_SET_COLOR,
            args: value,
            checked: color === value,
            swatch: `var(--session-tag-${value})`,
        })),
    ];
}
