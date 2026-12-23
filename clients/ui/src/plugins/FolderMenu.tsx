import { useEffect, useRef, useState } from "react";

import { ChevronDownIcon, FolderIcon } from "../components/Icons.tsx";
import { usePopoverPlacement } from "../components/usePopoverPlacement.ts";
import { folderName } from "../protocol/sessionGroups.ts";

interface FolderMenuProps {
    readonly folder: string | undefined;
    readonly folders: readonly string[];
    readonly onPick: (folder: string) => void;
}

export function FolderMenu({ folder, folders, onPick }: FolderMenuProps) {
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

    const choices = folder !== undefined && !folders.includes(folder) ? [folder, ...folders] : folders;
    return (
        <div className="customize-folder" ref={root}>
            <button
                type="button"
                className="ghost-btn"
                aria-haspopup="menu"
                aria-expanded={open}
                title={folder}
                disabled={choices.length === 0}
                onClick={() => setOpen(!open)}
            >
                <FolderIcon />
                {folder === undefined ? "No folder" : folderName(folder)}
                <ChevronDownIcon />
            </button>
            {open ? (
                <div className="folder-menu" role="menu" data-popover="below-start" style={placed}>
                    {choices.map((choice) => (
                        <button
                            key={choice}
                            type="button"
                            role="menuitem"
                            className="folder-item"
                            title={choice}
                            onClick={() => {
                                setOpen(false);
                                onPick(choice);
                            }}
                        >
                            <span className="folder-item-name">{folderName(choice)}</span>
                            <span className="folder-item-path">{choice}</span>
                        </button>
                    ))}
                </div>
            ) : null}
        </div>
    );
}
