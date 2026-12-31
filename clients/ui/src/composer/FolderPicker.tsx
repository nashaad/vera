import { useEffect, useRef, useState } from "react";

import { ChevronDownIcon, FolderIcon, LinkedFolderIcon, XIcon } from "../components/Icons.tsx";
import { usePopoverPlacement } from "../components/usePopoverPlacement.ts";
import { folderName } from "../protocol/sessionGroups.ts";
import { ADD_FOLDER_LABEL } from "../session/folders.ts";
import type { FolderChoice } from "./rules.ts";

export interface FolderPickerActions {
    readonly choices: readonly FolderChoice[];
    readonly onPick: (folder: string) => void;
    readonly onOpen: () => void;
}

// The extra folders a new session will get, on top of the one it starts in.
export interface FolderPickerExtra {
    readonly folders: readonly string[];
    // Absent when the host cannot add folders.
    readonly onAdd?: (() => void) | undefined;
    readonly onRemove: (folder: string) => void;
}

export interface FolderPickerProps extends FolderPickerActions {
    readonly extra?: FolderPickerExtra;
    readonly label: string;
    // The full path, shown as a tooltip; absent while no folder is chosen.
    readonly folder: string | undefined;
}

// The folder chip in New Chat: a button that opens a menu of recent folders.
export function FolderPicker({ label, folder, choices, onPick, onOpen, extra }: FolderPickerProps) {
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
        <div className="folder-picker" ref={root}>
            <button
                type="button"
                className="chip chip-button"
                aria-haspopup="menu"
                aria-expanded={open}
                title={folder}
                onClick={() => setOpen(!open)}
            >
                <FolderIcon className="chip-icon" />
                <span className="chip-label">{extra !== undefined && extra.folders.length > 0 ? `${label} +${extra.folders.length}` : label}</span>
                <ChevronDownIcon className="chip-chevron" />
            </button>
            {open ? (
                <div className="folder-menu" role="menu" data-popover="above-start" style={placed}>
                    {choices.map((choice) => (
                        <button
                            key={choice.folder}
                            type="button"
                            role="menuitem"
                            className="folder-item"
                            title={choice.folder}
                            onClick={() => {
                                setOpen(false);
                                onPick(choice.folder);
                            }}
                        >
                            <span className="folder-item-name">{choice.name}</span>
                            <span className="folder-item-path">{choice.folder}</span>
                        </button>
                    ))}
                    {choices.length > 0 ? <div className="folder-sep" /> : null}
                    <button
                        type="button"
                        role="menuitem"
                        className="folder-item"
                        onClick={() => {
                            setOpen(false);
                            onOpen();
                        }}
                    >
                        <span className="folder-item-name">Open folder…</span>
                    </button>
                    {extra === undefined || folder === undefined ? null : (
                        <AddedFolders extra={extra} onClose={() => setOpen(false)} />
                    )}
                </div>
            ) : null}
        </div>
    );
}

function AddedFolders({ extra, onClose }: { readonly extra: FolderPickerExtra; readonly onClose: () => void }) {
    const { folders, onAdd, onRemove } = extra;
    if (folders.length === 0 && onAdd === undefined) return null;
    return (
        <>
            <div className="folder-sep" />
            {folders.map((added) => (
                <button key={added} type="button" role="menuitem" className="folder-item added-folder" title={added} aria-label={`Remove ${folderName(added)}`} onClick={() => onRemove(added)}>
                    <LinkedFolderIcon className="chip-icon" />
                    <span className="folder-item-name">{folderName(added)}</span>
                    <XIcon className="added-folder-remove" />
                </button>
            ))}
            {onAdd === undefined ? null : (
                <button type="button" role="menuitem" className="folder-item" onClick={() => { onClose(); onAdd(); }}>
                    <span className="folder-item-name">{ADD_FOLDER_LABEL}</span>
                </button>
            )}
        </>
    );
}
