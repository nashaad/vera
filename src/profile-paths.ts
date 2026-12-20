import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { isPortablePluginName } from "./plugins/naming.ts";

export const VERA_HOME_ENV = "VERA_HOME";

export const DEFAULT_PROFILE_NAME = "default";

export function veraHomeDirectory(home?: string): string {
    if (home !== undefined) return join(home, ".vera");
    const override = process.env[VERA_HOME_ENV]?.trim();
    if (override !== undefined && override.length > 0) return override;
    return defaultVeraHomeDirectory();
}

// The home a Vera uses when VERA_HOME is unset.
export function defaultVeraHomeDirectory(): string {
    return join(homedir(), ".vera");
}

// One file per session blocked by `vera block`; see src/host/session-block.ts.
export function veraBlockedDirectoryIn(veraHome: string): string {
    return join(veraRuntimeDirectoryIn(veraHome), "blocked");
}

export function veraBlockedDirectory(home?: string): string {
    return veraBlockedDirectoryIn(selectedVeraHome(home));
}

export function veraMachineDirectoryIn(veraHome: string): string {
    return join(veraHome, "machine");
}

// The Vera home itself: the argument, else VERA_HOME, else ~/.vera.
// Helper `home` options are this, not the user's home that veraHomeDirectory takes.
export function selectedVeraHome(home?: string): string {
    return home === undefined ? veraHomeDirectory() : home;
}

export function veraFeedbackDirectoryIn(veraHome: string): string {
    return join(veraMachineDirectoryIn(veraHome), "feedback");
}

export function veraArcStoreRecordPathIn(veraHome: string): string {
    return join(veraMachineDirectoryIn(veraHome), "arc-store.json");
}

export function veraRuntimeDirectoryIn(veraHome: string): string {
    return join(veraHome, "runtime");
}

export function veraArcDatabasePathIn(veraHome: string): string {
    return join(veraRuntimeDirectoryIn(veraHome), "arc.db");
}

export function hostLifecyclePathIn(veraHome: string): string {
    return join(veraRuntimeDirectoryIn(veraHome), "host-lifecycle.json");
}

// Derived from the daily catalog scan; deleting it only loses miss history.
export function modelAvailabilityRecordPathIn(veraHome: string): string {
    return join(veraRuntimeDirectoryIn(veraHome), "model-availability.json");
}

export function modelAvailabilityRecordPath(home?: string): string {
    return modelAvailabilityRecordPathIn(selectedVeraHome(home));
}

export function veraMachineDirectory(home?: string): string {
    return veraMachineDirectoryIn(veraHomeDirectory(home));
}

export function veraProfileDirectory(_env = process.env, home?: string): string {
    return veraHomeDirectory(home);
}

export function veraRuntimeDirectory(_env = process.env, home?: string): string {
    return veraRuntimeDirectoryIn(veraHomeDirectory(home));
}

export class VeraProfileError extends Error {}

export function legacyProfileLayoutEntries(home?: string): readonly string[] {
    const root = veraHomeDirectory(home);
    return existsSync(join(root, "profiles")) ? ["profiles"] : [];
}

export function assertProfileLayout(home?: string): void {
    const root = veraHomeDirectory(home);
    if (existsSync(join(root, "user"))) {
        throw new VeraProfileError(
            `${join(root, "user")} is the old name for the machine tier.\n`
            + `Rename it, then start Vera again:\n`
            + `  mv ${join(root, "user")} ${veraMachineDirectory(home)}`,
        );
    }
    const found = legacyProfileLayoutEntries(home);
    if (found.length === 0) return;
    throw new VeraProfileError(
        `${root} still uses the profiles/ layout.\n`
        + `Run vera migrate-home, then start Vera again.`,
    );
}

export const EXTENSION_DATA_DIRECTORY = "extension-data";
export const PLUGINS_DIRECTORY = "plugins";
export const PLUGIN_REGISTRY_FILENAME = "plugins.json";
export const MODELS_DIRECTORY = "models";

// Downloaded local model weights. Profile state: `rm -rf ~/.vera` removes them.
export function veraModelsDirectoryIn(veraHome: string): string {
    return join(veraHome, MODELS_DIRECTORY);
}

export function voiceModelsDirectoryIn(veraHome: string): string {
    return join(veraModelsDirectoryIn(veraHome), "voice");
}

export function voiceModelDirectoryIn(veraHome: string, modelId: string): string {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(modelId)) throw new Error(`Invalid voice model id: ${modelId}`);
    return join(voiceModelsDirectoryIn(veraHome), modelId);
}

// The folder an extension writes profile state to, the same one the host hands it as `vera.storage.profile`.
export function extensionDataDirectoryIn(veraHome: string, id: string): string {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) throw new Error(`Invalid extension id: ${id}`);
    return join(veraHome, EXTENSION_DATA_DIRECTORY, id);
}

export function pluginsDirectoryIn(veraHome: string): string {
    return join(veraHome, PLUGINS_DIRECTORY);
}

export function pluginRegistryPathIn(veraHome: string): string {
    return join(veraMachineDirectoryIn(veraHome), PLUGIN_REGISTRY_FILENAME);
}

export function pluginDirectoryIn(veraHome: string, name: string): string {
    assertPluginEntryName(name);
    return join(pluginsDirectoryIn(veraHome), name);
}

export function pluginDataDirectoryIn(veraHome: string, name: string): string {
    assertPluginEntryName(name);
    return join(pluginsDirectoryIn(veraHome), ".data", name);
}

function assertPluginEntryName(name: string): void {
    if (!isPortablePluginName(name)) {
        throw new Error(`Invalid plugin name: ${name}`);
    }
}

export const HOME_OWNED_ROOT_ENTRIES = [
    "machine",
    EXTENSION_DATA_DIRECTORY,
    "runtime",
    "config.json",
    "pool.json",
    "preferences.json",
    "tui.json",
    "tui-themes.json",
    "tips.json",
    "trust-notices.json",
    "spawn-consent.json",
    "standing-nudges.json",
    "extensions",
    "extensions.json",
    PLUGINS_DIRECTORY,
    MODELS_DIRECTORY,
    "skills",
    "hooks",
    "memory",
    "agents",
    "rules",
    "AGENTS.md",
] as const;

export function installedExtensionIdsIn(veraHome: string): readonly string[] {
    const directory = join(veraHome, "extensions");
    let entries: string[];
    try {
        entries = readdirSync(directory);
    } catch {
        return [];
    }
    const ids = new Set<string>();
    for (const entry of entries) {
        if (entry === ".managed") {
            for (const managed of readManagedExtensionIds(join(directory, entry))) {
                ids.add(managed);
            }
            continue;
        }
        const id = readExtensionManifestId(join(directory, entry));
        if (id !== undefined) ids.add(id);
    }
    return [...ids].sort();
}

function readManagedExtensionIds(directory: string): readonly string[] {
    try {
        return readdirSync(directory)
            .filter((entry) => entry.endsWith(".json"))
            .map((entry) => entry.slice(0, -".json".length));
    } catch {
        return [];
    }
}

function readExtensionManifestId(directory: string): string | undefined {
    let text: string;
    try {
        text = readFileSync(join(directory, "vera.extension.json"), "utf8");
    } catch {
        return undefined;
    }
    try {
        const id: unknown = (JSON.parse(text) as { id?: unknown }).id;
        return typeof id === "string" && id.length > 0 ? id : undefined;
    } catch {
        return undefined;
    }
}

export function unrecognisedEntriesIn(veraHome: string): readonly string[] {
    if (!existsSync(veraHome)) return [];
    const owned = new Set<string>(HOME_OWNED_ROOT_ENTRIES);
    return readdirSync(veraHome)
        .filter((entry) => !entry.startsWith("."))
        .filter((entry) => !owned.has(entry))
        .sort();
}

export function unrecognisedHomeEntries(home?: string): readonly string[] {
    return unrecognisedEntriesIn(veraHomeDirectory(home));
}

export function legacyLayoutEntries(home?: string): readonly string[] {
    return legacyProfileLayoutEntries(home);
}
