import type { MenuEntry } from "./menus.ts";

export const PROJECT_ROW_ICON = "projects.rowIcon";
export const PROJECT_ROW_RENAME = "projects.rowRename";

// Pin and open have their own controls on a project row, so the menu holds rename and icon choice.
export function projectRowMenu(): readonly MenuEntry[] {
    return [
        { kind: "item", label: "Rename…", command: PROJECT_ROW_RENAME },
        { kind: "item", label: "Change icon…", command: PROJECT_ROW_ICON },
    ];
}
