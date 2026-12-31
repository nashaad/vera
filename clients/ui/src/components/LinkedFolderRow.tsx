import { folderName } from "../protocol/sessionGroups.ts";
import { LinkedFolderIcon } from "./Icons.tsx";

export interface LinkedFolderRowProps {
    readonly path: string;
    readonly onRemove: () => void;
}

export function LinkedFolderRow({ path, onRemove }: LinkedFolderRowProps) {
    const name = folderName(path);
    return (
        <li className="linked-folder-row" title={path}>
            <LinkedFolderIcon className="linked-folder-icon" />
            <span className="project-file-name">
                <span className="linked-folder-heading">
                    <span className="project-file-title">{name}</span>
                    <span className="linked-folder-device">This computer</span>
                </span>
                <span className="project-file-kind">Linked folder</span>
            </span>
            <button type="button" className="ghost-btn" aria-label={`Remove ${name}`} title="Remove folder"
                onClick={onRemove}>
                Remove
            </button>
        </li>
    );
}
