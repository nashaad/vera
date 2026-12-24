import {
    buildItems,
    type CustomizeItem,
    type ScopeGroup,
} from "../customize/catalog.ts";
import type { SourceInfo } from "../customize/wire.ts";
import type { ExtensionFailure, FolderCustomizationsAnswer } from "../protocol/bridge.ts";
import type { DesktopExtensionEntry } from "../protocol/extensions.ts";
import { itemName } from "./itemNames.ts";

export type PluginScope = "folder" | "home" | "builtin";

export interface PluginItem extends CustomizeItem {
    readonly scope: PluginScope;
    readonly extension?: DesktopExtensionEntry;
    // Set when the host names the installed extension a skill came from.
    readonly extensionId?: string;
    readonly pluginContents?: PluginContents;
}

export interface PluginContents {
    readonly skills: readonly string[];
    readonly agents: readonly string[];
}

export interface PluginFact {
    readonly label: string;
    readonly value: string;
    readonly code: boolean;
    // A long path may wrap only after a slash.
    readonly breaksAtSlash?: true;
}

// A group alone cannot tell an installed extension from an included one; pluginItems resolves that by id.
// Extensions and Other stay Built in here because their origin is unknown.
export function pluginScope(group: ScopeGroup): PluginScope {
    if (group === "This folder") return "folder";
    if (group === "Your home") return "home";
    return "builtin";
}

function extensionScopeId(scope: string | undefined): string | undefined {
    const prefix = "extension ";
    if (scope === undefined || !scope.startsWith(prefix)) return undefined;
    const id = scope.slice(prefix.length);
    return id.length === 0 ? undefined : id;
}

export function scopeLabel(scope: PluginScope, folder: string | undefined): string {
    if (scope === "home") return "Your home";
    if (scope === "folder") return folder ?? "This folder";
    return "Built in";
}

// Rule sources are named by their path; the path is on the meta line, so the row shows the file's name.
export function pluginName(item: PluginItem): string {
    return item.kind === "instructions" ? basename(item.name) : itemName(item.name);
}

export function pluginCommand(item: PluginItem): string | undefined {
    return item.kind === "skills" ? `/${item.name}` : undefined;
}

export function pluginEditorPath(item: PluginItem): string | undefined {
    if (item.kind === "plugins" || item.source?.plugin !== undefined || item.skill?.plugin !== undefined || item.agent?.plugin !== undefined) return undefined;
    return item.source?.path;
}

export function pluginOrigin(item: PluginItem): string | undefined {
    if (item.kind !== "skills" && item.kind !== "agents") return undefined;
    return item.skill?.plugin ?? item.agent?.plugin ?? item.source?.plugin;
}

// Names the rows a section hides after its first six, so the line says what opening it adds.
export function seeMoreLabel(names: readonly string[]): string | undefined {
    if (names.length === 0) return undefined;
    if (names.length === 1) return `See ${names[0]}`;
    if (names.length === 2) return `See ${names[0]} and ${names[1]}`;
    return `See ${names[0]}, ${names[1]}, and ${names.length - 2} more`;
}

export function pluginSheetMeta(item: PluginItem): readonly string[] {
    const origin = pluginOrigin(item);
    if (item.kind !== "plugins") {
        if (origin !== undefined) return [`From ${origin}`];
        if (item.scope === "builtin") return ["Included with Vera"];
    }
    if (item.kind === "plugins" || item.kind === "extensions") return [pluginOff(item) ? "Off" : "On"];
    return [item.extensionId === undefined ? "By you" : `From ${item.extensionId}`];
}

export function pluginFacts(item: PluginItem, folder: string | undefined): readonly PluginFact[] {
    const facts: PluginFact[] = [];
    const path = item.source?.path;
    if (path !== undefined) facts.push({ label: "Location", value: path, code: true, breaksAtSlash: true });
    else if (item.scope === "builtin") facts.push({ label: "Location", value: "Included with Vera", code: false });

    if (item.kind === "plugins") {
        const contents = item.source?.contents ?? "";
        if (contents.length > 0) facts.push({ label: "Includes", value: contents, code: false });
        return facts;
    }

    const loadsIn = item.scope === "folder" ? `${folder ?? "This folder"} only` : "Every folder";
    facts.push({ label: "Scope", value: scopeLabel(item.scope, folder), code: false });
    facts.push({ label: "Loads in", value: loadsIn, code: false });
    const command = pluginCommand(item);
    if (command !== undefined) facts.push({ label: "Command", value: command, code: true });
    if (item.source !== undefined) facts.push({ label: "Files", value: "1", code: false });
    return facts;
}

export function pluginExtensionOff(item: PluginItem): boolean {
    return item.extension !== undefined && !item.extension.enabled;
}

// A skill listed with status disabled is still read from disk, but it does not load.
export function pluginOff(item: PluginItem): boolean {
    return pluginExtensionOff(item) || item.source?.status === "disabled";
}

// The extensions list is what the window already reads; folder_customizations carries the same ids as manifest sources.
// A host extension a config.json entry names has no desktop entry, so its catalog row is the row the page shows.
export function pluginItems(
    reading: Pick<FolderCustomizationsAnswer, "skills" | "startsOn" | "agents" | "sources">,
    failures: readonly ExtensionFailure[],
    extensions: readonly DesktopExtensionEntry[],
): PluginItem[] {
    const installedDesktop = extensions.filter((extension) => !extension.included);
    const desktopById = new Map(installedDesktop.map((extension) => [extension.id, extension]));
    const pluginNames = new Set(
        reading.sources.filter((source) => source.category === "plugins").map((source) => source.name),
    );
    const heldByPlugin = new Map(installedDesktop.flatMap((extension) =>
        extension.plugin === undefined ? [] : [[extension.plugin, extension] as const]));
    const hostIds = new Set(
        reading.sources.filter((source) => source.category === "extensions").map((source) => source.name),
    );
    // A skill or agent an extension brought is the user's own when that extension is installed or configured.
    const installedIds = new Set([...hostIds, ...desktopById.keys()]);
    const contents = new Map<string, { skills: string[]; agents: string[] }>();
    const addPart = (plugin: string | undefined, kind: "skills" | "agents", name: string): void => {
        if (plugin === undefined) return;
        let parts = contents.get(plugin);
        if (parts === undefined) {
            parts = { skills: [], agents: [] };
            contents.set(plugin, parts);
        }
        parts[kind].push(name);
    };
    for (const skill of reading.skills) addPart(skill.plugin, "skills", skill.name);
    for (const agent of reading.agents) addPart(agent.plugin, "agents", agent.name);
    const known = new Set(extensions.map((extension) => extension.id));
    const items: PluginItem[] = buildItems(reading, failures)
        // The window's own list names a failed extension it still holds; the host row would repeat it.
        .filter((item) => !(item.kind === "extensions" && item.failed && known.has(item.name)))
        .map((item): PluginItem => {
            const plugin = item.skill?.plugin ?? item.agent?.plugin ?? item.source?.plugin;
            if (item.kind === "plugins") {
                return {
                    ...item,
                    scope: "home",
                    ...(item.source === undefined ? {} : { source: withAbout(item.source, heldByPlugin.get(item.name)) }),
                    pluginContents: contents.get(item.name) ?? { skills: [], agents: [] },
                };
            }
            if (plugin !== undefined && (item.kind === "skills" || item.kind === "agents")) {
                return { ...item, scope: "home" };
            }
            if (item.kind === "extensions") {
                // A host failure has no source, so its group names an origin the page cannot place.
                if (item.failed) return { ...item, group: "Your home", scope: "home" };
                const extension = desktopById.get(item.name);
                return {
                    ...item,
                    description: extension === undefined ? item.description : extensionDescription(extension),
                    scope: pluginScope(item.group),
                    ...(extension === undefined ? {} : { extension }),
                };
            }
            const id = item.group === "Extensions" ? extensionScopeId(item.source?.scope) : undefined;
            if (id !== undefined && installedIds.has(id)) {
                return { ...item, scope: "home", extensionId: id };
            }
            return { ...item, scope: pluginScope(item.group) };
        });
    for (const extension of installedDesktop) {
        if (hostIds.has(extension.id)) continue;
        // The plugin's own row stands for the extension inside it.
        if (extension.plugin !== undefined && pluginNames.has(extension.plugin)) continue;
        items.push({
            key: `extensions:desktop:${extension.id}`,
            kind: "extensions",
            name: extension.id,
            description: extensionDescription(extension),
            group: "Your home",
            scope: "home",
            failed: false,
            current: false,
            extension,
        });
    }
    return items;
}

// A plugin that holds only an extension may come without a description. An extension that is off is not listed.
function withAbout<Source extends { readonly about?: string }>(source: Source, held: DesktopExtensionEntry | undefined): Source {
    if (source.about !== undefined && source.about.length > 0) return source;
    return { ...source, about: held === undefined ? "An extension for Vera." : extensionDescription(held) };
}

function extensionDescription(extension: DesktopExtensionEntry): string {
    if (extension.themes.length === 1) return `Adds the theme ${extension.themes[0]}.`;
    if (extension.themes.length > 1) return `Adds the themes ${extension.themes.join(", ")}.`;
    if (extension.hasCommands || extension.commands.length > 0) return "Adds commands to this window.";
    if (extension.hasMain) return "Adds a process to this window.";
    return "A desktop extension.";
}

function basename(path: string): string {
    const trimmed = path.replace(/[\\/]+$/, "");
    const index = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
    return index < 0 ? trimmed : trimmed.slice(index + 1);
}
