import type { MenuEntry } from "../commands/menus.ts";
import { ChevronDownIcon } from "../components/Icons.tsx";
import type { InstallChooserSource } from "../protocol/bridge.ts";
import { MenuButton } from "./MenuButton.tsx";

const CREATE_SKILL = "plugins.createSkill";

// Only the macOS picker can offer folders and files at once.
function installEntries(platform: string): readonly (MenuEntry & { readonly command: InstallChooserSource })[] {
    if (platform === "darwin") {
        return [{ kind: "item", label: "Install a plugin…", detail: "From a folder or file on this computer", command: "any" }];
    }
    return [
        { kind: "item", label: "Install from a folder…", detail: "A plugin folder on this computer", command: "folder" },
        { kind: "item", label: "Install from a file…", detail: "A plugin file on this computer", command: "file" },
    ];
}

interface AddMenuProps {
    readonly platform: string;
    readonly busy: boolean;
    readonly onInstall: (from: InstallChooserSource) => void;
    readonly onCreateSkill: () => void;
}

export function AddMenu({ platform, busy, onInstall, onCreateSkill }: AddMenuProps) {
    const entries: readonly MenuEntry[] = [
        ...installEntries(platform),
        { kind: "item", label: "Create a skill", detail: "Vera writes it with you in a new chat", command: CREATE_SKILL },
    ];
    const run = (command: string): void => {
        if (command === CREATE_SKILL) onCreateSkill();
        else onInstall(command as InstallChooserSource);
    };
    return (
        <MenuButton className="plugins-add" data-plugins-add disabled={busy} entries={entries} onRun={run}>
            Add
            <ChevronDownIcon />
        </MenuButton>
    );
}

// The empty page's button: straight to the picker where there is one, otherwise the same two choices.
export function InstallButton({ platform, busy, onInstall }: Omit<AddMenuProps, "onCreateSkill">) {
    if (platform === "darwin") {
        return (
            <button type="button" className="ghost-btn" data-plugins-install disabled={busy} onClick={() => onInstall("any")}>
                Install a plugin
            </button>
        );
    }
    return (
        <MenuButton
            className="ghost-btn"
            data-plugins-install
            disabled={busy}
            entries={installEntries(platform)}
            onRun={(command) => onInstall(command as InstallChooserSource)}
        >
            Install a plugin
        </MenuButton>
    );
}
