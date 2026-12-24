import type { MenuEntry } from "../commands/menus.ts";
import { ChevronDownIcon } from "../components/Icons.tsx";
import { folderName } from "../protocol/sessionGroups.ts";
import { MenuButton } from "./MenuButton.tsx";

const OPEN_SKILLS = "plugins.openSkillsFolder";

export interface FolderChoice {
    readonly folder: string;
    readonly folders: readonly string[];
    readonly missing: boolean;
    readonly onPick: (folder: string) => void;
    readonly onOpenSkills: () => void;
}

export function FolderPicker({ folder, folders, missing, onPick, onOpenSkills }: FolderChoice) {
    // A folder that no longer exists is named on the button and is not offered again.
    const listed = folders.includes(folder) ? folders : [folder, ...folders];
    const choices = missing ? listed.filter((candidate) => candidate !== folder) : listed;
    const entries: MenuEntry[] = choices.map((candidate) => ({
        kind: "item",
        label: folderName(candidate),
        title: candidate,
        command: candidate,
        ...(candidate === folder ? { detail: "Showing now" } : {}),
    }));
    if (!missing) entries.push({ kind: "separator" }, { kind: "item", label: "Open skills folder", command: OPEN_SKILLS });
    const run = (command: string): void => {
        if (command === OPEN_SKILLS) onOpenSkills();
        else onPick(command);
    };
    return (
        <MenuButton
            className="plugins-folder"
            data-plugins-folder
            title={folder}
            disabled={entries.length === 0}
            entries={entries}
            onRun={run}
        >
            {folderName(folder)}
            <ChevronDownIcon />
        </MenuButton>
    );
}
