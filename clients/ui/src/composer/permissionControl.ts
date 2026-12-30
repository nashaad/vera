import type { ReactNode } from "react";

// The permission mode of the composer's session, or of the one it is about to start, as the add menu shows it.
export interface PermissionControl {
    readonly current: string;
    readonly fullAccess: boolean;
    readonly disabled: boolean;
    readonly title: string;
    // A refused change, said under the composer because the menu has closed by then.
    readonly problem?: string | undefined;
    readonly menu: () => ReactNode;
}

export interface PermissionMenuHandlers {
    // /permissions with no argument asks for the menu.
    readonly onOpen: () => void;
    readonly onClose: () => void;
}
