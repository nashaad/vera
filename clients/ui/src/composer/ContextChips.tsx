import { BranchIcon, FolderIcon, LaptopIcon } from "../components/Icons.tsx";
import { CHAT_FOLDER_LABEL, folderName } from "../protocol/sessionGroups.ts";
import { deviceLabel } from "../pages/devices.ts";
import { uiPlatform } from "../session/windows-paths.ts";
import { ADD_FOLDER_LABEL } from "../session/folders.ts";
import { FolderMenuChip, type FolderMenuItem } from "./FolderMenuChip.tsx";
import { FolderPicker, type FolderPickerActions, type FolderPickerExtra } from "./FolderPicker.tsx";
import { FOLDER_MISSING_TITLE, MOVE_TO_FOLDER_LABEL } from "./rules.ts";

export const NO_FOLDER_LABEL = "No folder";

export interface ContextChipsProps {
    readonly platform?: string;
    readonly folder: string | undefined;
    readonly branch: string | undefined;
    // A chat names no folder; its chip says Chat and shows no path.
    readonly chat?: boolean;
    // The session's folder was deleted or moved; the chip keeps the name and turns to a warning.
    readonly missing?: boolean;
    // Present in New Chat, where the folder can be changed; absent in a session, where it is fixed.
    readonly picker?: FolderPickerActions & { readonly extra?: FolderPickerExtra };
    // Present on a chat that can be moved into a folder.
    readonly move?: { readonly onMove: () => void; readonly disabled: boolean };
    // Present in a session: the count of extra folders and the way to add one.
    readonly folders?: { readonly extra: number; readonly onAdd: () => void; readonly disabled: boolean };
}

export function ContextChips({ platform = uiPlatform(), folder, branch, chat = false, missing = false, picker, move, folders }: ContextChipsProps) {
    const name = chat ? CHAT_FOLDER_LABEL : folder === undefined ? undefined : folderName(folder);
    const label = name !== undefined && folders !== undefined && folders.extra > 0 ? `${name} +${folders.extra}` : name;
    const items: FolderMenuItem[] = [
        ...(chat && move !== undefined ? [{ label: MOVE_TO_FOLDER_LABEL, onSelect: move.onMove }] : []),
        ...(folders === undefined ? [] : [{ label: ADD_FOLDER_LABEL, onSelect: folders.onAdd }]),
    ];
    return (
        <div className="context-chips">
            <span className="chip">
                <LaptopIcon className="chip-icon" />
                {deviceLabel(platform)}
            </span>
            {picker !== undefined ? (
                <FolderPicker
                    label={folder === undefined ? NO_FOLDER_LABEL : folderName(folder)}
                    folder={folder}
                    {...picker}
                />
            ) : label === undefined ? null : items.length > 0 ? (
                <FolderMenuChip
                    label={label}
                    title={chat ? undefined : missing ? FOLDER_MISSING_TITLE : folder}
                    missing={missing}
                    disabled={move?.disabled === true || folders?.disabled === true}
                    items={items}
                />
            ) : (
                <span className="chip" title={chat ? undefined : missing ? FOLDER_MISSING_TITLE : folder} data-missing={missing ? "true" : undefined}>
                    <FolderIcon className="chip-icon" />
                    <span className="chip-label">{label}</span>
                </span>
            )}
            {branch === undefined ? null : (
                <span className="chip chip-ghost" title={branch}>
                    <BranchIcon className="chip-icon" />
                    <span className="chip-label">{branch}</span>
                </span>
            )}
        </div>
    );
}
