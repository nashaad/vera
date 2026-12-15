import { openConfigFile } from "../overlays/store.ts";
import type { CommandRegistry } from "./registry.ts";

export const CONFIG_FILE_COMMAND = {
    id: "help.editConfigFile",
    title: "Edit config.json",
    paletteSearchText: "Edit config.json json config settings home provider model",
};

export function registerConfigFileCommands(registry: CommandRegistry, available: boolean): () => void {
    if (!available) return () => {};
    return registry.register({ ...CONFIG_FILE_COMMAND, run: () => openConfigFile() });
}
