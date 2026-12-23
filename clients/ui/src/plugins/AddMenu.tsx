import { useEffect, useRef, useState } from "react";

import { ChevronDownIcon, PlusIcon } from "../components/Icons.tsx";
import { usePopoverPlacement } from "../components/usePopoverPlacement.ts";
import type { CustomizeKind } from "../customize/catalog.ts";
import type { DesktopExtensionsState } from "../customize/useDesktopExtensions.ts";
import type { DesktopBridge } from "../protocol/bridge.ts";
import { childPath } from "../views/files.ts";

interface AddMenuProps {
    readonly extensions: DesktopExtensionsState;
    readonly kind: CustomizeKind;
    readonly pluginBusy: boolean;
    readonly choosePlugin: () => void;
    readonly bridge: DesktopBridge | undefined;
    readonly home: string | undefined;
    readonly folder: string | undefined;
    readonly createSkill: () => void;
    readonly openSkills: (scope: "home" | "folder") => void;
}

export function AddMenu({ extensions, kind, pluginBusy, choosePlugin, bridge, home, folder, createSkill, openSkills }: AddMenuProps) {
    const [open, setOpen] = useState(false);
    const root = useRef<HTMLDivElement>(null);
    const placed = usePopoverPlacement(open, root);
    useEffect(() => {
        if (!open) return undefined;
        const onPointer = (event: MouseEvent): void => {
            if (root.current !== null && event.target instanceof Node && !root.current.contains(event.target)) setOpen(false);
        };
        const onKey = (event: KeyboardEvent): void => {
            if (event.key === "Escape") setOpen(false);
        };
        document.addEventListener("mousedown", onPointer);
        document.addEventListener("keydown", onKey);
        return () => {
            document.removeEventListener("mousedown", onPointer);
            document.removeEventListener("keydown", onKey);
        };
    }, [open]);
    return (
        <div className="plugins-add" ref={root}>
            <button
                type="button"
                className="solid-btn"
                aria-haspopup="menu"
                aria-expanded={open}
                disabled={kind !== "skills" && (extensions.busy || pluginBusy)}
                onClick={() => setOpen(!open)}
            >
                <PlusIcon />
                Add
                <ChevronDownIcon />
            </button>
            {open ? (
                <div className="folder-menu" role="menu" data-popover="below-end" style={placed}>
                    {kind === "skills" ? <>
                        <button type="button" role="menuitem" className="folder-item" data-skills-create onClick={() => { setOpen(false); createSkill(); }}>
                            <span className="folder-item-name">Create with Vera</span>
                            <span className="folder-item-path">Vera writes the skill with you</span>
                        </button>
                        <button type="button" role="menuitem" className="folder-item" data-skills-open-home disabled={bridge === undefined || home === undefined} onClick={() => { setOpen(false); openSkills("home"); }}>
                            <span className="folder-item-name">Open your home skills folder</span>
                            <span className="folder-item-path">{home === undefined ? "Home unavailable" : childPath(home, "skills")}</span>
                        </button>
                        {folder === undefined ? null : <button type="button" role="menuitem" className="folder-item" data-skills-open-folder disabled={bridge === undefined} onClick={() => { setOpen(false); openSkills("folder"); }}>
                            <span className="folder-item-name">Open this folder's skills folder</span>
                            <span className="folder-item-path">{childPath(childPath(folder, ".vera"), "skills")}</span>
                        </button>}
                    </> : <button
                        type="button"
                        role="menuitem"
                        className="folder-item"
                        data-desktop-extension-install={kind === "extensions" ? "" : undefined}
                        data-plugin-install={kind === "plugins" ? "" : undefined}
                        onClick={() => {
                            setOpen(false);
                            if (kind === "plugins") choosePlugin();
                            else extensions.choose();
                        }}
                    >
                        <span className="folder-item-name">{kind === "plugins" ? "Install from folder" : "Install from file"}</span>
                        <span className="folder-item-path">{kind === "plugins" ? "A plugin folder" : "An unpacked extension package"}</span>
                    </button>}
                </div>
            ) : null}
        </div>
    );
}
