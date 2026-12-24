import { statSync } from "node:fs";

import type { InstallChooserSource, PluginInstallPreviewResult, PluginInstallChoice } from "../../../ui/src/protocol/bridge.ts";
import type { ExtensionPreviewResult } from "../../../ui/src/protocol/extensions.ts";

// The picker types come from Electron; this module only reads their shape, so tests can run without it.
export interface ChooserDialogOptions {
    readonly properties: ("openFile" | "openDirectory" | "createDirectory")[];
    readonly filters?: { readonly name: string; readonly extensions: string[] }[];
}

export interface ChooserPick {
    readonly canceled: boolean;
    readonly filePaths: string[];
}

export interface ChooserWiring {
    readonly platform: string;
    readonly pick: (options: ChooserDialogOptions) => Promise<ChooserPick>;
    readonly previewFolder: (source: string) => Promise<PluginInstallPreviewResult>;
    readonly previewFile: (path: string) => Promise<ExtensionPreviewResult>;
}

const EXTENSION_FILTER = { name: "Desktop extension packages", extensions: ["tgz", "gz"] };
const REFUSED = "That window cannot install plugins.";

export function isInstallChooserSource(value: unknown): value is InstallChooserSource {
    return value === "any" || value === "folder" || value === "file";
}

// Electron cannot offer a folder and a file in one picker outside macOS, so "any" falls back to a folder there.
export function resolveSource(from: InstallChooserSource, platform: string): "folder" | "file" | "any" {
    return from === "any" && platform !== "darwin" ? "folder" : from;
}

export function pickerOptions(source: "folder" | "file" | "any"): ChooserDialogOptions {
    if (source === "folder") return { properties: ["openDirectory", "createDirectory"] };
    if (source === "file") return { properties: ["openFile"], filters: [EXTENSION_FILTER] };
    return { properties: ["openFile", "openDirectory"], filters: [EXTENSION_FILTER] };
}

function isFolderPath(path: string): boolean {
    return statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
}

// One picker answers with what it holds: a folder goes through the plugin preview, a file through the extension preview.
export async function chooseInstall(from: unknown, wiring: ChooserWiring): Promise<PluginInstallChoice> {
    if (!isInstallChooserSource(from)) return { kind: "plugin", ok: false, reason: REFUSED };
    const source = resolveSource(from, wiring.platform);
    const picked = await wiring.pick(pickerOptions(source));
    const path = picked.filePaths[0];
    if (picked.canceled || path === undefined) return { kind: "cancelled" };
    const folder = source === "folder" || (source === "any" && isFolderPath(path));
    if (folder) return { kind: "plugin", ...(await wiring.previewFolder(path)) };
    return { kind: "extension", ...(await wiring.previewFile(path)) };
}
