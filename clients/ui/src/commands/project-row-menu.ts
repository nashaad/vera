import type { MenuEntry } from "./menus.ts";

export const PROJECT_ROW_ICON = "projects.rowIcon";

// Pin and open have their own controls on a project row, so the menu holds icon choice.
export function projectRowMenu(): readonly MenuEntry[] {
    return [{ kind: "item", label: "Change icon…", command: PROJECT_ROW_ICON }];
}
