import { fg, StyledText, type TextChunk } from "@opentui/core";

import { PLUGIN_BROWSER_COMMAND, PLUGIN_BROWSER_EXTENSION } from "../../src/core-extensions/customize/commands.ts";
import type {
    ClientExtensionCommandDescriptor,
} from "../../src/extensions/client-registry.ts";
import type { SkillCatalogUpdate } from "../../src/engine/protocol.ts";
import type {
    ExtensionCommandDescriptor,
    ExtensionCommandResult,
} from "../../src/extensions/commands.ts";
import {
    parseExtensionManagerCommand,
    tokenizeExtensionManagerArguments,
    type ExtensionManagerCommand,
} from "../../src/extensions/manager-command.ts";
import {
    parsePluginManagerCommand,
    tokenizePluginManagerArguments,
    type PluginManagerCommand,
} from "../../src/plugins/command.ts";
import type { SettingsDestination } from "../../src/engine/settings-destination.ts";
import { TUI_ACCENT, TUI_MUTED, TUI_TEXT } from "./state.ts";
import { tuiKeyHint } from "./keymap.ts";
import type { TuiSessionLeaveDisposition } from "./session-lifecycle.ts";

export type TuiCommandArgumentKind = "model" | "mention" | "plugin-operation";

export const PLUGIN_OPERATIONS = [
    "list", "show", "install", "enable", "disable", "remove", "migrate",
] as const;

export const TUI_SLASH_GROUPS = ["built in", "extensions", "skills"] as const;

export type TuiSlashGroup = (typeof TUI_SLASH_GROUPS)[number];

export interface TuiCommandCatalogEntry {
    readonly name: string;
    readonly description: string;
    readonly usage: string;
    readonly group?: TuiSlashGroup;
    readonly arguments?: TuiCommandArgumentKind;
}

export interface OpenRewindTuiCommandAction {
    readonly type: "open_rewind";
}

export interface OpenForkTuiCommandAction {
    readonly type: "open_fork";
}

export interface UpdateModelTuiCommandAction {
    readonly type: "update_model";
    readonly model: string;
}

export interface UpdateReasoningTuiCommandAction {
    readonly type: "update_reasoning";
    readonly reasoningEffort: string;
}

export interface UpdatePermissionsTuiCommandAction {
    readonly type: "update_permissions";
    readonly mode: string;
    readonly scope?: "global";
}

export interface OpenSettingsDestinationTuiCommandAction {
    readonly type: "open_settings_destination";
    readonly destination: SettingsDestination;
}

export interface SelectAgentTuiCommandAction {
    readonly type: "select_agent";
    readonly name: string;
}

export interface OpenPreferencesListTuiCommandAction {
    readonly type: "open_preferences_list";
}

export interface OpenStandingNudgesTuiCommandAction {
    readonly type: "open_standing_nudges";
}

export interface OpenConfigureTuiCommandAction {
    readonly type: "open_configure";
}

export interface OpenCommandPaletteTuiCommandAction {
    readonly type: "open_command_palette";
}

export interface OpenHelpTuiCommandAction {
    readonly type: "open_help";
    readonly tab?: "general" | "keys";
}

export interface PrefillComposerTuiCommandAction {
    readonly type: "prefill_composer";
    readonly text: string;
}

export interface OpenThemePickerTuiCommandAction {
    readonly type: "open_theme_picker";
}

export interface OpenAnimationsPreviewTuiCommandAction {
    readonly type: "open_animations_preview";
}

export interface OpenResumePickerTuiCommandAction {
    readonly type: "open_resume_picker";
}

export interface OpenWorkTabTuiCommandAction {
    readonly type: "open_work_tab";
}

export interface ToggleSessionRailTuiCommandAction {
    readonly type: "toggle_session_rail";
}

export interface OpenSearchTuiCommandAction {
    readonly type: "open_search";
}

export interface OpenSubagentsPickerTuiCommandAction {
    readonly type: "open_subagents_picker";
}

export interface GoToParentTuiCommandAction {
    readonly type: "go_to_parent";
}

export interface GoBackTuiCommandAction {
    readonly type: "go_back";
}

export interface ReconnectTuiCommandAction {
    readonly type: "reconnect";
}

export interface CreateSessionTuiCommandAction {
    readonly type: "create_session";
    readonly sourceDisposition?: TuiSessionLeaveDisposition;
}

export interface ResumeViewedSessionTuiCommandAction {
    readonly type: "resume_viewed_session";
}

export interface UpdateSessionNameTuiCommandAction {
    readonly type: "update_session_name";
    readonly name: string | null;
}

export interface ImportSessionTuiCommandAction {
    readonly type: "import_session";
    readonly path: string;
}

export interface OpenImportPickerTuiCommandAction {
    readonly type: "open_import_picker";
}

export interface CloneSessionTuiCommandAction {
    readonly type: "clone_session";
}

export interface CompactSessionTuiCommandAction {
    readonly type: "compact_session";
}

export interface CloseSessionTuiCommandAction {
    readonly type: "close_session";
}

export interface ShowDiagnosticsTuiCommandAction {
    readonly type: "show_diagnostics";
}

export interface ShowExtensionsTuiCommandAction {
    readonly type: "show_extensions";
}

export interface ManageExtensionsTuiCommandAction {
    readonly type: "manage_extensions";
    readonly command: Exclude<ExtensionManagerCommand, { readonly operation: "list" }>;
}

export interface ManagePluginsTuiCommandAction {
    readonly type: "manage_plugins";
    readonly command: PluginManagerCommand;
}

export interface ShowDoctorTuiCommandAction {
    readonly type: "show_doctor";
}

export interface ShowResetTuiCommandAction {
    readonly type: "show_reset";
}

export interface OpenUsageTuiCommandAction {
    readonly type: "open_usage";
}

export interface RunUpdateTuiCommandAction {
    readonly type: "run_update";
}

export interface WriteFailureReportTuiCommandAction {
    readonly type: "write_failure_report";
}

export interface ReloadClientExtensionsTuiCommandAction {
    readonly type: "reload_client_extensions";
}

export interface AddCurrentModelToPoolTuiCommandAction {
    readonly type: "pool_current_model";
}

export interface TuiCommandErrorAction {
    readonly type: "command_error";
    readonly message: string;
}

export interface RunExtensionTuiCommandAction {
    readonly type: "run_extension";
    readonly command: string;
    readonly invocationCommand?: string;
    readonly argumentsText: string;
    readonly source: string;
    readonly origin: "direct" | "client" | "host";
}

export interface InvokeSkillTuiCommandAction {
    readonly type: "invoke_skill";
    readonly name: string;
    readonly argumentsText: string;
}

export interface OpenModelBrowseAction {
    readonly type: "open_model_browse";
}

export interface OpenModelUtilityAction {
    readonly type: "open_model_utility";
    readonly utility: "dials" | "verify";
}

export type TuiCommandAction =
    | OpenModelBrowseAction
    | OpenModelUtilityAction
    | ResumeViewedSessionTuiCommandAction
    | OpenRewindTuiCommandAction
    | OpenForkTuiCommandAction
    | UpdateModelTuiCommandAction
    | UpdateReasoningTuiCommandAction
    | UpdatePermissionsTuiCommandAction
    | OpenSettingsDestinationTuiCommandAction
    | SelectAgentTuiCommandAction
    | OpenPreferencesListTuiCommandAction
    | OpenStandingNudgesTuiCommandAction
    | OpenConfigureTuiCommandAction
    | OpenCommandPaletteTuiCommandAction
    | OpenHelpTuiCommandAction
    | PrefillComposerTuiCommandAction
    | OpenThemePickerTuiCommandAction
    | OpenAnimationsPreviewTuiCommandAction
    | OpenResumePickerTuiCommandAction
    | OpenWorkTabTuiCommandAction
    | ToggleSessionRailTuiCommandAction
    | OpenSearchTuiCommandAction
    | OpenSubagentsPickerTuiCommandAction
    | GoToParentTuiCommandAction
    | GoBackTuiCommandAction
    | ReconnectTuiCommandAction
    | CreateSessionTuiCommandAction
    | UpdateSessionNameTuiCommandAction
    | CloneSessionTuiCommandAction
    | CompactSessionTuiCommandAction
    | CloseSessionTuiCommandAction
    | ShowDiagnosticsTuiCommandAction
    | ShowExtensionsTuiCommandAction
    | ManageExtensionsTuiCommandAction
    | ManagePluginsTuiCommandAction
    | ShowDoctorTuiCommandAction
    | ShowResetTuiCommandAction
    | OpenUsageTuiCommandAction
    | RunUpdateTuiCommandAction
    | WriteFailureReportTuiCommandAction
    | ReloadClientExtensionsTuiCommandAction
    | AddCurrentModelToPoolTuiCommandAction
    | RunExtensionTuiCommandAction
    | InvokeSkillTuiCommandAction
    | ImportSessionTuiCommandAction
    | OpenImportPickerTuiCommandAction
    | TuiCommandErrorAction;

export function isPluginBrowserAction(action: TuiCommandAction | undefined): boolean {
    return action?.type === "run_extension"
        && action.origin === "client"
        && action.source === PLUGIN_BROWSER_EXTENSION
        && action.invocationCommand === PLUGIN_BROWSER_COMMAND;
}

export type TuiCommandScope = "focused_agent" | "main_session" | "application";

export function tuiCommandScope(action: TuiCommandAction): TuiCommandScope {
    switch (action.type) {
        case "update_model":
        case "update_reasoning":
        case "update_permissions":
        case "select_agent":
        case "open_configure":
        case "open_resume_picker":
        case "resume_viewed_session":
        case "open_subagents_picker":
        case "go_to_parent":
        case "go_back":
        case "create_session":
        case "update_session_name":
        case "import_session":
        case "open_import_picker":
            return "focused_agent";
        case "open_model_utility":
            return action.utility === "dials" ? "focused_agent" : "application";
        case "open_model_browse":
            return "application";
        case "open_settings_destination":
            return action.destination.kind === "provider"
                    || action.destination.kind === "model_shortlist"
                    || action.destination.kind === "model_assignments"
                    || action.destination.kind === "model_assignment"
                ? "application"
                : "focused_agent";
        case "open_rewind":
        case "open_fork":
        case "reconnect":
        case "clone_session":
        case "compact_session":
        case "close_session":
        case "invoke_skill":
            return "main_session";
        case "open_preferences_list":
        case "open_standing_nudges":
        case "open_work_tab":
        case "toggle_session_rail":
        case "open_search":
        case "open_command_palette":
        case "open_help":
        case "prefill_composer":
        case "open_theme_picker":
        case "open_animations_preview":
        case "show_diagnostics":
        case "show_extensions":
        case "manage_extensions":
        case "manage_plugins":
        case "show_doctor":
        case "show_reset":
        case "open_usage":
        case "run_update":
        case "write_failure_report":
        case "reload_client_extensions":
        case "pool_current_model":
        case "run_extension":
        case "command_error":
            return "application";
    }
}

export const TUI_PALETTE_GROUPS = [
    "Session",
    "Settings",
    "Extensions",
] as const;

export type TuiPaletteGroup = (typeof TUI_PALETTE_GROUPS)[number];

export interface TuiPaletteActionDefinition {
    readonly name: string;
    readonly label: string;
    readonly description: string;
    readonly group: TuiPaletteGroup;
    readonly keyHint?: string;
    readonly slashName?: string;
    readonly action: TuiCommandAction;
    readonly isAvailable?: () => boolean;
}

export type TuiPaletteEntry = TuiPaletteActionDefinition;

export interface TuiCommandDefinition {
    readonly name: string;
    readonly aliases?: readonly string[];
    readonly description: string;
    readonly usage: string;
    readonly prefixPriority?: "builtin" | "extension" | "skill";
    readonly action?: OpenRewindTuiCommandAction
        | OpenForkTuiCommandAction
        | OpenModelBrowseAction
        | OpenPreferencesListTuiCommandAction
        | OpenStandingNudgesTuiCommandAction
        | OpenSettingsDestinationTuiCommandAction
        | OpenConfigureTuiCommandAction
        | OpenCommandPaletteTuiCommandAction
        | OpenHelpTuiCommandAction
        | OpenThemePickerTuiCommandAction
        | OpenAnimationsPreviewTuiCommandAction
        | OpenResumePickerTuiCommandAction
        | OpenWorkTabTuiCommandAction
        | ToggleSessionRailTuiCommandAction
        | OpenSearchTuiCommandAction
        | OpenSubagentsPickerTuiCommandAction
        | GoToParentTuiCommandAction
        | GoBackTuiCommandAction
        | ReconnectTuiCommandAction
        | CreateSessionTuiCommandAction
        | CloneSessionTuiCommandAction
        | CompactSessionTuiCommandAction
        | CloseSessionTuiCommandAction
        | ShowDiagnosticsTuiCommandAction
        | ShowExtensionsTuiCommandAction
        | ShowDoctorTuiCommandAction
        | ShowResetTuiCommandAction
        | OpenUsageTuiCommandAction
        | RunUpdateTuiCommandAction
        | WriteFailureReportTuiCommandAction
        | ReloadClientExtensionsTuiCommandAction;
    readonly palette?: TuiPaletteActionDefinition;
    readonly arguments?: TuiCommandArgumentKind;
    readonly isAvailable?: () => boolean;
    readonly parse?: (argumentsText: string) => TuiCommandAction;
}

const REWIND_COMMAND = {
    name: "rewind",
    description: "Rewind the active conversation",
    usage: "/rewind",
} as const satisfies TuiCommandCatalogEntry;

const FORK_COMMAND = {
    name: "fork",
    description: "Fork from an earlier prompt",
    usage: "/fork",
} as const satisfies TuiCommandCatalogEntry;

const MODEL_COMMAND = {
    name: "model",
    description: "Change the model for the next turn",
    usage: "/model <model-id>",
} as const satisfies TuiCommandCatalogEntry;

const EFFORT_COMMAND = {
    name: "effort",
    description: "Change reasoning effort for the next turn",
    usage: "/effort [level]",
} as const satisfies TuiCommandCatalogEntry;

const PERMISSIONS_COMMAND = {
    name: "permissions",
    description: "Change Vera's default permission mode",
    usage: "/permissions <mode>",
} as const satisfies TuiCommandCatalogEntry;

const AGENT_COMMAND = {
    name: "agent",
    description: "Switch agents: instructions, tools, skills and posture",
    usage: "/agent [name]",
} as const satisfies TuiCommandCatalogEntry;

const SETTINGS_COMMAND = {
    name: "settings",
    description: "Model, reasoning, permissions, and theme",
    usage: "/settings",
} as const satisfies TuiCommandCatalogEntry;

const NUDGES_COMMAND = {
    name: "nudges",
    description: "Manage profile preferences for matching turns",
    usage: "/nudges",
} as const satisfies TuiCommandCatalogEntry;

const CONFIGURE_COMMAND = {
    name: "configure",
    description: "Choose a Vera configuration file to edit",
    usage: "/configure",
} as const satisfies TuiCommandCatalogEntry;

const PALETTE_COMMAND = {
    name: "palette",
    description: "Search actions, commands, and keyboard shortcuts",
    usage: "/palette",
} as const satisfies TuiCommandCatalogEntry;

const THEMES_COMMAND = {
    name: "themes",
    description: "Change the TUI theme",
    usage: "/themes",
} as const satisfies TuiCommandCatalogEntry;

const ANIMATIONS_COMMAND = {
    name: "animations",
    description: "Preview every activity strip at the current animation level",
    usage: "/animations",
} as const satisfies TuiCommandCatalogEntry;

const RESUME_COMMAND = {
    name: "resume",
    description: "Switch to another conversation",
    usage: "/resume",
} as const satisfies TuiCommandCatalogEntry;

const WORK_COMMAND = {
    name: "work",
    description: "Show every session that needs you or is running",
    usage: "/work",
} as const satisfies TuiCommandCatalogEntry;

const SIDEBAR_COMMAND = {
    name: "sidebar",
    description: "Show or hide the sidebar of running sessions",
    usage: "/sidebar",
} as const satisfies TuiCommandCatalogEntry;

const SEARCH_COMMAND = {
    name: "search",
    description: "Search past work",
    usage: "/search",
} as const satisfies TuiCommandCatalogEntry;

const SUBAGENTS_COMMAND = {
    name: "subagents",
    description: "List this conversation's subagents",
    usage: "/subagents",
} as const satisfies TuiCommandCatalogEntry;

const BACK_COMMAND = {
    name: "back",
    description: "Return to the conversation you came from",
    usage: "/back",
} as const satisfies TuiCommandCatalogEntry;

const PARENT_COMMAND = {
    name: "parent",
    description: "Switch to the parent conversation",
    usage: "/parent",
} as const satisfies TuiCommandCatalogEntry;

const CLEAR_COMMAND = {
    name: "clear",
    description: "Start a new conversation",
    usage: "/clear [stop|keep]",
} as const satisfies TuiCommandCatalogEntry;

const RENAME_COMMAND = {
    name: "rename",
    description: "Name or unname this conversation",
    usage: "/rename [name]",
} as const satisfies TuiCommandCatalogEntry;

const IMPORT_COMMAND = {
    name: "import",
    description: "Bring in a Claude Code or Codex conversation",
    usage: "/import [path]",
} as const satisfies TuiCommandCatalogEntry;

const CLONE_COMMAND = {
    name: "clone",
    description: "Duplicate this conversation",
    usage: "/clone",
} as const satisfies TuiCommandCatalogEntry;

const CLOSE_COMMAND = {
    name: "close",
    description: "Stop this conversation and keep the file",
    usage: "/close",
} as const satisfies TuiCommandCatalogEntry;

const COMPACT_COMMAND = {
    name: "compact",
    description: "Summarize earlier messages to free context",
    usage: "/compact",
} as const satisfies TuiCommandCatalogEntry;

const MODELS_COMMAND = {
    name: "models",
    description: "Browse every model, with scores and prices",
    usage: "/models",
} as const satisfies TuiCommandCatalogEntry;

const DIAGNOSTICS_COMMAND = {
    name: "diagnostics",
    description: "Show live turn and model activity",
    usage: "/diagnostics",
} as const satisfies TuiCommandCatalogEntry;

const EXTENSIONS_COMMAND = {
    name: "extensions",
    description: "Manage installed extensions",
    usage: "/extensions",
} as const satisfies TuiCommandCatalogEntry;

const EXTENSION_COMMAND = {
    name: "extension",
    description: "Install, enable, disable, remove, or reload an extension",
    usage: "/extension <op> …",
} as const satisfies TuiCommandCatalogEntry;

const PLUGIN_COMMAND = {
    name: "plugins",
    description: "Browse definitions or manage plugins",
    usage: "/plugins <op> …",
    arguments: "plugin-operation",
} as const satisfies TuiCommandCatalogEntry;

const DOCTOR_COMMAND = {
    name: "doctor",
    description: "Check resident hosts and Vera process health",
    usage: "/doctor",
} as const satisfies TuiCommandCatalogEntry;

const RESET_COMMAND = {
    name: "factory-reset",
    description: "Reset Vera to a working build, moving your data aside",
    usage: "/factory-reset",
} as const satisfies TuiCommandCatalogEntry;

const USAGE_COMMAND = {
    name: "usage",
    description: "Open this machine's usage page in the browser",
    usage: "/usage",
} as const satisfies TuiCommandCatalogEntry;

const UPDATE_COMMAND = {
    name: "update",
    description: "Update Vera to the latest version",
    usage: "/update",
} as const satisfies TuiCommandCatalogEntry;

const FAILURE_REPORT_COMMAND = {
    name: "failure-report",
    description: "Write a shareable report of recorded model failures",
    usage: "/failure-report",
} as const satisfies TuiCommandCatalogEntry;

const RELOAD_EXTENSIONS_COMMAND = {
    name: "reload-extensions",
    description: "Reload extensions in the TUI without restarting Vera",
    usage: "/reload-extensions",
} as const satisfies TuiCommandCatalogEntry;

export const BUILTIN_COMMANDS = [
    REWIND_COMMAND,
    FORK_COMMAND,
    MODEL_COMMAND,
    EFFORT_COMMAND,
    PERMISSIONS_COMMAND,
    AGENT_COMMAND,
    SETTINGS_COMMAND,
    NUDGES_COMMAND,
    CONFIGURE_COMMAND,
    THEMES_COMMAND,
    ANIMATIONS_COMMAND,
    RESUME_COMMAND,
    WORK_COMMAND,
    SIDEBAR_COMMAND,
    SEARCH_COMMAND,
    SUBAGENTS_COMMAND,
    PARENT_COMMAND,
    BACK_COMMAND,
    CLEAR_COMMAND,
    RENAME_COMMAND,
    IMPORT_COMMAND,
    CLONE_COMMAND,
    CLOSE_COMMAND,
    COMPACT_COMMAND,
    DIAGNOSTICS_COMMAND,
    EXTENSIONS_COMMAND,
    EXTENSION_COMMAND,
    PLUGIN_COMMAND,
    DOCTOR_COMMAND,
    RESET_COMMAND,
    USAGE_COMMAND,
    UPDATE_COMMAND,
    FAILURE_REPORT_COMMAND,
    RELOAD_EXTENSIONS_COMMAND,
    MODELS_COMMAND,
    PALETTE_COMMAND,
] as const satisfies readonly TuiCommandCatalogEntry[];

export class TuiCommandRegistry {
    private readonly commands = new Map<string, TuiCommandDefinition>();
    private readonly aliases = new Map<string, string>();
    private readonly paletteActions = new Map<string, TuiPaletteActionDefinition>();

    registerCommand(command: TuiCommandDefinition): void {
        const names = [command.name, ...(command.aliases ?? [])];
        if (new Set(names).size !== names.length) throw new Error(`Duplicate TUI command alias: /${command.name}`);
        for (const name of names) if (this.hasCommand(name)) {
            throw new Error(`Duplicate TUI command: /${name}`);
        }
        if (command.palette !== undefined) {
            this.registerPaletteAction(command.palette);
        }
        this.commands.set(command.name, command);
        for (const alias of command.aliases ?? []) this.aliases.set(alias, command.name);
    }

    registerPaletteAction(action: TuiPaletteActionDefinition): void {
        if (this.paletteActions.has(action.name)) {
            throw new Error(`Duplicate TUI palette action: ${action.name}`);
        }
        this.paletteActions.set(action.name, action);
    }

    unregisterCommand(
        name: string,
        expected?: TuiCommandDefinition,
    ): void {
        const command = this.commands.get(name);
        if (command === undefined || (expected !== undefined && command !== expected)) {
            return;
        }
        this.commands.delete(name);
        for (const alias of command.aliases ?? []) this.aliases.delete(alias);
        if (command.palette !== undefined) {
            this.paletteActions.delete(command.palette.name);
        }
    }

    registeredCommands(
        names?: ReadonlySet<string>,
    ): readonly TuiCommandCatalogEntry[] {
        return [...this.commands.values()].filter(
            (command) => (names?.has(command.name) ?? true)
                && (command.isAvailable?.() ?? true),
        ).map((command) => ({
            name: command.name,
            description: command.description,
            usage: command.usage,
            group: command.prefixPriority === "extension"
                ? "extensions" as const
                : command.prefixPriority === "skill"
                ? "skills" as const
                : "built in" as const,
            ...(command.arguments === undefined
                ? {}
                : { arguments: command.arguments }),
        }));
    }

    hasCommand(name: string): boolean {
        return this.commands.has(name) || this.aliases.has(name);
    }

    commandNames(): readonly string[] {
        return [...this.commands.keys()];
    }

    reservedCommandNames(): readonly string[] {
        return [...this.commands.keys(), ...this.aliases.keys()];
    }

    registeredPaletteActions(): readonly TuiPaletteActionDefinition[] {
        return [...this.paletteActions.values()].filter(
            (action) => action.isAvailable?.() ?? true,
        );
    }

    suggestions(input: string): readonly TuiCommandCatalogEntry[] {
        const text = input.trimStart();
        if (!text.startsWith("/") || /\s/.test(text)) {
            return [];
        }
        const prefix = text.slice(1);
        const matching = this.registeredCommands().filter((command) =>
            command.name.startsWith(prefix)
            || (this.commands.get(command.name)?.aliases ?? [])
                .some((alias) => alias.startsWith(prefix))
        );
        return TUI_SLASH_GROUPS.flatMap((group) =>
            matching.filter((command) => slashGroup(command) === group)
        );
    }

    argumentPrefix(
        input: string,
    ): { kind: TuiCommandArgumentKind; prefix: string } | undefined {
        const match = /^\s*\/([a-z][a-z0-9-]*)\s+(\S*)$/.exec(input);
        if (match === null) {
            return undefined;
        }
        const name = match[1] ?? "";
        const kind = this.commands.get(this.aliases.get(name) ?? name)?.arguments;
        return kind === undefined ? undefined : { kind, prefix: match[2] ?? "" };
    }

    completion(input: string): string | undefined {
        const text = input.trimStart();
        const suggestions = this.suggestions(input);
        if (suggestions.length === 0) {
            return undefined;
        }

        const prefix = text.slice(1);
        const completedName = sharedPrefix(
            suggestions.map((command) => command.name),
        );
        // An alias match can share less with the typed text than the text itself.
        if (completedName === prefix || !completedName.startsWith(prefix)) {
            return undefined;
        }

        const leadingWhitespace = input.slice(0, input.length - text.length);
        return `${leadingWhitespace}/${completedName}`;
    }

    dispatch(input: string): TuiCommandAction | undefined {
        const text = input.trim();
        if (!text.startsWith("/")) {
            return undefined;
        }

        const separatorIndex = text.search(/\s/);
        const commandEnd = separatorIndex === -1 ? text.length : separatorIndex;
        const name = text.slice(1, commandEnd);
        const exactCommand = this.commands.get(this.aliases.get(name) ?? name);
        if (
            exactCommand !== undefined
            && !(exactCommand.isAvailable?.() ?? true)
        ) {
            return {
                type: "command_error",
                message: `/${name} is unavailable`,
            };
        }
        let command = exactCommand;
        if (command === undefined) {
            const matches = [...this.commands.values()].filter((candidate) =>
                candidate.name.startsWith(name)
                && (candidate.isAvailable?.() ?? true)
            );
            const builtinMatches = matches.filter(
                (candidate) => candidate.prefixPriority !== "extension"
                    && candidate.prefixPriority !== "skill",
            );
            const extensionMatches = matches.filter(
                (candidate) => candidate.prefixPriority === "extension",
            );
            const eligibleMatches = builtinMatches.length > 0
                ? builtinMatches
                : extensionMatches.length > 0
                ? extensionMatches
                : matches;
            if (eligibleMatches.length !== 1) {
                return undefined;
            }
            const [uniqueMatch] = eligibleMatches;
            if (uniqueMatch === undefined) {
                return undefined;
            }
            command = uniqueMatch;
        }

        const argumentsText = text.slice(commandEnd).trim();
        if (command.parse !== undefined) {
            return command.parse(argumentsText);
        }
        if (argumentsText.length > 0 || command.action === undefined) {
            return {
                type: "command_error",
                message: `Usage: ${command.usage}`,
            };
        }
        return command.action;
    }

    // Only called when dispatch found nothing. "/Users/x" or "/tmp/a.txt" is a path, not a command.
    unknownCommandMessage(input: string, availableNames?: ReadonlySet<string>): string | undefined {
        const match = /^\s*\/([^\s/.]+)(\s|$)/.exec(input);
        const name = match?.[1];
        if (name === undefined) {
            return undefined;
        }
        const names = this.registeredCommands(availableNames).map((command) => command.name);
        const sharingPrefix = names.filter((candidate) => candidate.startsWith(name));
        let closest = sharingPrefix.slice(0, 3);
        if (closest.length === 0) {
            let best = 3;
            for (const candidate of names) {
                const distance = editDistance(name, candidate);
                if (distance < best) {
                    best = distance;
                    closest = [candidate];
                }
            }
        }
        const unknown = `Unknown command: /${name}`;
        if (closest.length === 0) {
            return unknown;
        }
        const options = closest.map((candidate) => `/${candidate}`);
        const last = options.pop();
        const list = options.length === 0 ? last : `${options.join(", ")} or ${last}`;
        return `${unknown}. Did you mean ${list}?`;
    }
}

export function registerExtensionTuiCommands(
    registry: TuiCommandRegistry,
    commands: readonly (
        ExtensionCommandDescriptor | ClientExtensionCommandDescriptor
    )[],
    origin: RunExtensionTuiCommandAction["origin"] = "host",
): () => void {
    const names = new Set<string>();
    for (const command of commands) {
        for (const name of [
            command.name,
            ...("aliases" in command ? command.aliases ?? [] : []),
        ]) {
            if (registry.hasCommand(name) || names.has(name)) {
                throw new Error(`Duplicate TUI command: /${name}`);
            }
            names.add(name);
        }
    }
    const definitions = commands.map((command): TuiCommandDefinition => {
        const palette = "palette" in command ? command.palette : undefined;
        const isAvailable = "isAvailable" in command
            ? command.isAvailable
            : undefined;
        const run = (argumentsText: string): TuiCommandAction => ({
            type: "run_extension",
            command: command.name,
            argumentsText,
            source: command.source,
            origin,
        });
        return {
            name: command.name,
            ...("aliases" in command && command.aliases !== undefined
                ? { aliases: [...command.aliases] }
                : {}),
            description: command.description,
            usage: command.usage,
            prefixPriority: "extension",
            ...(command.arguments === undefined
                ? {}
                : { arguments: command.arguments }),
            ...(isAvailable === undefined
                ? {}
                : { isAvailable }),
            parse: run,
            palette: {
                name: `extension:${command.source}:${command.name}`,
                label: palette?.label ?? command.description,
                description: palette?.description ?? "",
                group: palette?.group ?? "Extensions",
                ...(palette?.keyHint === undefined
                    ? {}
                    : { keyHint: palette.keyHint }),
                slashName: command.name,
                action: run(""),
                ...(isAvailable === undefined
                    ? {}
                    : { isAvailable }),
            },
        };
    });
    const registered: TuiCommandDefinition[] = [];
    try {
        for (const definition of definitions) {
            registry.registerCommand(definition);
            registered.push(definition);
        }
    } catch (error) {
        for (const definition of registered) {
            registry.unregisterCommand(definition.name, definition);
        }
        throw error;
    }
    let disposed = false;
    return () => {
        if (disposed) return;
        disposed = true;
        for (const definition of definitions) {
            registry.unregisterCommand(definition.name, definition);
        }
    };
}

export function registerSkillTuiCommands(
    registry: TuiCommandRegistry,
    skills: SkillCatalogUpdate["skills"],
): { readonly dispose: () => void; readonly warnings: readonly string[] } {
    const registered: TuiCommandDefinition[] = [];
    const warnings: string[] = [];
    for (const skill of skills) {
        if (registry.hasCommand(skill.name)) {
            warnings.push(
                `Skill ${skill.name} cannot register /${skill.name}: that command already exists.`,
            );
            continue;
        }
        const definition: TuiCommandDefinition = {
            name: skill.name,
            description: skill.description,
            usage: `/${skill.name} [arguments]`,
            prefixPriority: "skill",
            parse: (argumentsText) => ({
                type: "invoke_skill",
                name: skill.name,
                argumentsText,
            }),
        };
        registry.registerCommand(definition);
        registered.push(definition);
    }
    let disposed = false;
    return {
        warnings,
        dispose: (): void => {
            if (disposed) return;
            disposed = true;
            for (const definition of registered) {
                registry.unregisterCommand(definition.name, definition);
            }
        },
    };
}

export function extensionCommandResultText(
    result: ExtensionCommandResult,
): string {
    if (result.body.kind === "text") {
        return `${result.source}: ${result.body.text}`;
    }
    if (result.body.kind === "handled") {
        return result.source;
    }
    return `${result.source} [${result.body.level}]: ${result.body.text}`;
}

function editDistance(a: string, b: string): number {
    let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
    for (let i = 1; i <= a.length; i++) {
        const current = [i];
        for (let j = 1; j <= b.length; j++) {
            const substitution = (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1);
            current.push(Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, substitution));
        }
        previous = current;
    }
    return previous[b.length] ?? 0;
}

function sharedPrefix(values: readonly string[]): string {
    let prefix = values[0] ?? "";
    for (const value of values.slice(1)) {
        while (!value.startsWith(prefix)) {
            prefix = prefix.slice(0, -1);
        }
    }
    return prefix;
}

export function tuiSuggestionWindow(
    count: number,
    selectedIndex: number,
    maxRows: number,
): { start: number; rows: number; hidden: number } {
    const room = Math.max(1, maxRows);
    if (count <= room) {
        return { start: 0, rows: count, hidden: 0 };
    }
    const rows = Math.max(1, room - 1);
    const selected = Math.max(0, Math.min(selectedIndex, count - 1));
    const start = Math.max(0, Math.min(selected - rows + 1, count - rows));
    return {
        start: selected < start ? selected : start,
        rows,
        hidden: count - rows,
    };
}

const SLASH_GROUP_WIDTH = Math.max(
    0,
    ...TUI_SLASH_GROUPS.map((group) => group.length),
) + 2;

function slashGroup(command: TuiCommandCatalogEntry): TuiSlashGroup {
    return command.group ?? "built in";
}

export function tuiSuggestionGaps(
    commands: readonly TuiCommandCatalogEntry[],
    grouped: boolean,
    compact = false,
): number {
    if (!grouped) return 0;
    const transitions = commands.filter((command, index) =>
        index > 0
        && commands[index - 1] !== undefined
        && slashGroup(commands[index - 1]!) !== slashGroup(command)
    ).length;
    return compact && commands.length > 0
        ? transitions + (transitions + 1)
        : transitions;
}

export const SLASH_COMPACT_WIDTH = 36;

export function tuiCommandArgumentHint(
    commands: readonly TuiCommandCatalogEntry[],
    input: string,
): string | undefined {
    const match = /^\/([a-z][a-z0-9-]*) $/.exec(input);
    if (match === null) {
        return undefined;
    }
    const command = commands.find((entry) => entry.name === match[1]);
    if (command === undefined || (command.arguments !== undefined && command.arguments !== "plugin-operation")) {
        return undefined;
    }
    const prefix = `/${command.name} `;
    if (!command.usage.startsWith(prefix)) {
        return undefined;
    }
    const hint = command.usage.slice(prefix.length);
    return hint.length > 0 ? hint : undefined;
}

export function renderTuiCommandSuggestions(
    commands: readonly TuiCommandCatalogEntry[],
    selectedIndex = -1,
    maxWidth?: number,
    hidden = 0,
    grouped = false,
    compact = false,
): StyledText {
    const chunks: TextChunk[] = [];
    if (compact) {
        commands.forEach((command, index) => {
            const active = index === selectedIndex;
            const previous = commands[index - 1];
            const opensGroup = grouped
                && (previous === undefined
                    || slashGroup(previous) !== slashGroup(command));
            if (index > 0) {
                chunks.push(fg(TUI_MUTED)(opensGroup ? "\n\n" : "\n"));
            }
            if (opensGroup) {
                chunks.push(fg(TUI_MUTED)(`${slashGroup(command)}\n`));
            }
            chunks.push(active ? fg(TUI_ACCENT)("› ") : fg(TUI_MUTED)("  "));
            chunks.push(fg(active ? TUI_ACCENT : TUI_TEXT)(
                `/${command.name}`,
            ));
        });
        if (hidden > 0) {
            chunks.push(fg(TUI_MUTED)(`\n  … ${hidden} more`));
        }
        return new StyledText(chunks);
    }
    const commandWidth = Math.max(
        0,
        ...commands.map((command) => command.name.length),
    );
    const gutter = grouped ? SLASH_GROUP_WIDTH : 0;
    const markerWidth = grouped || selectedIndex >= 0 ? 2 : 0;
    const descriptionWidth = maxWidth === undefined
        ? Number.POSITIVE_INFINITY
        : Math.max(
            1,
            maxWidth - (markerWidth + gutter + 1 + commandWidth + 2),
        );
    commands.forEach((command, index) => {
        const active = index === selectedIndex;
        const previous = commands[index - 1];
        const opensGroup = grouped
            && (previous === undefined
                || slashGroup(previous) !== slashGroup(command));
        if (index > 0) {
            chunks.push(fg(TUI_MUTED)(opensGroup ? "\n\n" : "\n"));
        }
        if (markerWidth > 0) {
            chunks.push(active ? fg(TUI_ACCENT)("› ") : fg(TUI_MUTED)("  "));
        }
        if (grouped) {
            chunks.push(fg(TUI_MUTED)(
                (opensGroup ? slashGroup(command) : "").padEnd(gutter),
            ));
        }
        chunks.push(fg(active ? TUI_ACCENT : TUI_TEXT)(
            `/${command.name.padEnd(commandWidth)}`,
        ));
        const description = command.description.length > descriptionWidth
            ? `${command.description.slice(0, Math.max(0, descriptionWidth - 1))}\u2026`
            : command.description;
        chunks.push(fg(TUI_MUTED)(`  ${description}`));
    });
    if (hidden > 0) {
        chunks.push(fg(TUI_MUTED)(`\n  \u2026 ${hidden} more`));
    }
    return new StyledText(chunks);
}

export function tuiCommandSuggestionWidth(
    terminalColumns: number,
    horizontalInset: number,
    occupiedLeftColumns = 0,
): number {
    return Math.max(
        1,
        terminalColumns - horizontalInset - occupiedLeftColumns,
    );
}

export function tuiArgumentSuggestions(
    values: readonly string[],
    prefix: string,
): readonly string[] {
    const lower = prefix.toLowerCase();
    if (lower.length === 0) {
        return values;
    }
    const starts = values.filter((value) =>
        value.toLowerCase().startsWith(lower)
    );
    const contains = values.filter((value) =>
        !value.toLowerCase().startsWith(lower)
        && value.toLowerCase().includes(lower)
    );
    return [...starts, ...contains];
}

export function tuiArgumentCompletion(
    values: readonly string[],
    prefix: string,
): string | undefined {
    const suggestions = tuiArgumentSuggestions(values, prefix).filter((value) =>
        value.toLowerCase().startsWith(prefix.toLowerCase())
    );
    if (suggestions.length === 0) {
        return undefined;
    }
    const completed = sharedPrefix(suggestions);
    if (completed.length > prefix.length) {
        return completed;
    }
    return suggestions.some((value) =>
            value.toLowerCase() === prefix.toLowerCase()
        )
        ? `${prefix} `
        : undefined;
}

export function tuiWithArgument(input: string, value: string): string {
    return input.replace(/\S*$/, value);
}

export function renderTuiArgumentSuggestions(
    values: readonly string[],
    selectedIndex = -1,
): StyledText {
    const chunks: TextChunk[] = [];
    values.forEach((value, index) => {
        const active = index === selectedIndex;
        if (index > 0) {
            chunks.push(fg(TUI_MUTED)("\n"));
        }
        chunks.push(active ? fg(TUI_ACCENT)("› ") : fg(TUI_MUTED)("  "));
        chunks.push(fg(active ? TUI_ACCENT : TUI_TEXT)(value));
    });
    return new StyledText(chunks);
}

export function tuiCommandSuggestionsText(styled: StyledText): string {
    return styled.chunks.map((chunk) => chunk.text).join("");
}

export function createBuiltinTuiCommandRegistry(): TuiCommandRegistry {
    return createConfiguredBuiltinTuiCommandRegistry([]);
}

export function createConfiguredBuiltinTuiCommandRegistry(
    _disabledExtensionIds: readonly string[],
): TuiCommandRegistry {
    const registry = new TuiCommandRegistry();
    registry.registerCommand({
        ...REWIND_COMMAND,
        action: { type: "open_rewind" },
        palette: {
            name: "rewind",
            label: "Rewind conversation",
            description: "undo back to an earlier prompt",
            group: "Session",
            slashName: "rewind",
            action: { type: "open_rewind" },
        },
    });
    registry.registerCommand({
        ...FORK_COMMAND,
        action: { type: "open_fork" },
        palette: {
            name: "fork",
            label: "Fork conversation",
            description: "branch from an earlier prompt",
            group: "Session",
            slashName: "fork",
            action: { type: "open_fork" },
        },
    });
    registry.registerCommand({
        ...MODEL_COMMAND,
        parse: (argumentsText) => argumentsText.length === 0
            ? {
                type: "open_settings_destination",
                destination: { kind: "model" },
            }
            : { type: "update_model", model: argumentsText },
        palette: {
            name: "model",
            label: "Switch model",
            description: "change the model for the next turn",
            group: "Settings",
            slashName: "model",
            action: {
                type: "open_settings_destination",
                destination: { kind: "model" },
            },
        },
    });
    registry.registerCommand({
        ...EFFORT_COMMAND,
        parse: (argumentsText) => isReasoningEffort(argumentsText)
            ? { type: "update_reasoning", reasoningEffort: argumentsText }
            : argumentsText.length === 0
                ? {
                    type: "open_settings_destination",
                    destination: { kind: "reasoning" },
                }
                : { type: "command_error", message: `Usage: ${EFFORT_COMMAND.usage}` },
        palette: {
            name: "effort",
            label: "Change reasoning effort",
            description: "how much the model thinks before answering",
            group: "Settings",
            keyHint: tuiKeyHint("cycle-reasoning"),
            slashName: "effort",
            action: {
                type: "open_settings_destination",
                destination: { kind: "reasoning" },
            },
        },
    });
    registry.registerCommand({
        ...PERMISSIONS_COMMAND,
        parse: (argumentsText) => {
            const [mode, scope, ...rest] = argumentsText.split(/\s+/)
                .filter((word) => word.length > 0);
            if (mode === undefined) {
                return {
                    type: "open_settings_destination",
                    destination: { kind: "permission_mode" },
                };
            }
            if (
                !isApprovalMode(mode)
                || rest.length > 0
                || (scope !== undefined && scope !== "default")
            ) {
                return {
                    type: "command_error",
                    message: `Usage: ${PERMISSIONS_COMMAND.usage}`,
                };
            }
            return {
                type: "update_permissions",
                mode,
                scope: "global",
            };
        },
        palette: {
            name: "permission_mode",
            label: "Change permission mode",
            description: "how much Vera asks before running commands",
            group: "Settings",
            slashName: "permissions",
            action: {
                type: "open_settings_destination",
                destination: { kind: "permission_mode" },
            },
        },
    });
    registry.registerCommand({
        ...AGENT_COMMAND,
        parse: (argumentsText) =>
            argumentsText.length === 0
                ? {
                    type: "open_settings_destination",
                    destination: { kind: "agent" },
                }
                : /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(argumentsText)
                ? { type: "select_agent", name: argumentsText }
                : {
                    type: "command_error",
                    message: `Usage: ${AGENT_COMMAND.usage}`,
                },
        palette: {
            name: "agent",
            label: "Switch agents",
            description: "instructions, tools, skills and posture, as one thing",
            group: "Settings",
            slashName: "agent",
            action: {
                type: "open_settings_destination",
                destination: { kind: "agent" },
            },
        },
    });
    registry.registerCommand({
        ...SETTINGS_COMMAND,
        action: {
            type: "open_settings_destination",
            destination: { kind: "settings" },
        },
        palette: {
            name: "settings",
            label: "Open settings",
            description: "model, reasoning, permissions, and theme",
            group: "Settings",
            slashName: "settings",
            action: {
                type: "open_settings_destination",
                destination: { kind: "settings" },
            },
        },
    });
    registry.registerCommand({
        ...NUDGES_COMMAND,
        action: { type: "open_standing_nudges" },
        palette: {
            name: "standing_nudges",
            label: "Standing nudges",
            description: "profile preferences applied to matching turns",
            group: "Settings",
            slashName: "nudges",
            action: { type: "open_standing_nudges" },
        },
    });
    registry.registerCommand({
        ...CONFIGURE_COMMAND,
        action: { type: "open_configure" },
        palette: {
            name: "configure",
            label: "Configure files",
            description: "choose a profile or repo config file to edit",
            group: "Settings",
            slashName: "configure",
            action: { type: "open_configure" },
        },
    });
    registry.registerCommand({
        ...THEMES_COMMAND,
        action: { type: "open_theme_picker" },
        palette: {
            name: "theme",
            label: "Change theme",
            description: "recolor the TUI",
            group: "Settings",
            slashName: "themes",
            action: { type: "open_theme_picker" },
        },
    });
    registry.registerCommand({
        ...ANIMATIONS_COMMAND,
        action: { type: "open_animations_preview" },
        palette: {
            name: "animations",
            label: "Preview animations",
            description: "every activity strip, playing at your level",
            group: "Settings",
            slashName: "animations",
            action: { type: "open_animations_preview" },
        },
    });
    registry.registerCommand({
        ...RESUME_COMMAND,
        action: { type: "open_resume_picker" },
        palette: {
            name: "resume",
            label: "Switch conversation",
            description: "reopen another conversation",
            group: "Session",
            slashName: "resume",
            action: { type: "open_resume_picker" },
        },
    });
    registry.registerCommand({
        ...WORK_COMMAND,
        action: { type: "open_work_tab" },
        palette: {
            name: "work",
            label: "Show work",
            description: "what needs you and what is running",
            group: "Session",
            slashName: "work",
            action: { type: "open_work_tab" },
        },
    });
    registry.registerCommand({
        ...SIDEBAR_COMMAND,
        action: { type: "toggle_session_rail" },
        palette: {
            name: "sidebar",
            label: "Toggle sidebar",
            description: "running sessions and their status",
            group: "Session",
            slashName: "sidebar",
            action: { type: "toggle_session_rail" },
        },
    });
    registry.registerCommand({
        ...SEARCH_COMMAND,
        action: { type: "open_search" },
        palette: {
            name: "search",
            label: "Search past work",
            description: "find a message, a command, or a file",
            group: "Session",
            slashName: "search",
            action: { type: "open_search" },
        },
    });
    registry.registerCommand({
        ...SUBAGENTS_COMMAND,
        action: { type: "open_subagents_picker" },
        palette: {
            name: "subagents",
            label: "List subagents",
            description: "see and open this conversation's subagents",
            group: "Session",
            slashName: "subagents",
            action: { type: "open_subagents_picker" },
        },
    });
    registry.registerCommand({
        ...PARENT_COMMAND,
        action: { type: "go_to_parent" },
        palette: {
            name: "parent",
            label: "Go to parent conversation",
            description: "jump back to the conversation that spawned this one",
            group: "Session",
            slashName: "parent",
            action: { type: "go_to_parent" },
        },
    });
    registry.registerCommand({
        ...BACK_COMMAND,
        action: { type: "go_back" },
        palette: {
            name: "back",
            label: "Go back",
            description: "return to the conversation you came from",
            group: "Session",
            slashName: "back",
            action: { type: "go_back" },
        },
    });
    registry.registerPaletteAction({
        name: "reconnect",
        label: "Reconnect host",
        description: "reattach to the host, or restart it",
        group: "Session",
        action: { type: "reconnect" },
    });
    registry.registerCommand({
        ...CLEAR_COMMAND,
        aliases: ["new"],
        parse: (argumentsText) => {
            if (argumentsText.length === 0) return { type: "create_session" };
            if (argumentsText === "stop") {
                return { type: "create_session", sourceDisposition: "stop" };
            }
            if (argumentsText === "keep") {
                return { type: "create_session", sourceDisposition: "keep_running" };
            }
            return { type: "command_error", message: `Usage: ${CLEAR_COMMAND.usage}` };
        },
        palette: {
            name: "clear",
            label: "New conversation",
            description: "start a new conversation; choose close or keep running",
            group: "Session",
            slashName: "clear",
            action: { type: "create_session" },
        },
    });
    registry.registerCommand({
        ...RENAME_COMMAND,
        parse: (argumentsText) => ({
            type: "update_session_name",
            name: argumentsText.length === 0 ? null : argumentsText,
        }),
        palette: {
            name: "rename",
            label: "Rename conversation",
            description: "give this conversation a name",
            group: "Session",
            slashName: "rename",
            action: { type: "prefill_composer", text: "/rename " },
        },
    });
    registry.registerCommand({
        ...IMPORT_COMMAND,
        parse: (argumentsText) => argumentsText.length === 0
            ? { type: "open_import_picker" }
            : { type: "import_session", path: argumentsText },
        palette: {
            name: "import",
            label: "Import conversation",
            description: "bring in a Claude Code or Codex conversation",
            group: "Session",
            slashName: "import",
            action: { type: "open_import_picker" },
        },
    });
    registry.registerCommand({
        ...CLONE_COMMAND,
        action: { type: "clone_session" },
        palette: {
            name: "clone",
            label: "Duplicate conversation",
            description: "copy this conversation into a new one",
            group: "Session",
            slashName: "clone",
            action: { type: "clone_session" },
        },
    });
    registry.registerCommand({
        ...CLOSE_COMMAND,
        action: { type: "close_session" },
        palette: {
            name: "close",
            label: "Close conversation",
            description: "stop this conversation and keep the file on screen",
            group: "Session",
            keyHint: tuiKeyHint("close_session"),
            slashName: "close",
            action: { type: "close_session" },
        },
    });
    registry.registerCommand({
        ...COMPACT_COMMAND,
        action: { type: "compact_session" },
        palette: {
            name: "compact",
            label: "Summarize earlier messages",
            description: "free context without losing the transcript",
            group: "Session",
            slashName: "compact",
            action: { type: "compact_session" },
        },
    });
    registry.registerCommand({
        ...DIAGNOSTICS_COMMAND,
        action: { type: "show_diagnostics" },
        palette: {
            name: "diagnostics",
            label: "Show diagnostics",
            description: "inspect the current turn and model request",
            group: "Session",
            slashName: "diagnostics",
            action: { type: "show_diagnostics" },
        },
    });
    registry.registerCommand({
        ...EXTENSIONS_COMMAND,
        action: { type: "show_extensions" },
        palette: {
            name: "extensions",
            label: "Manage extensions",
            description: "enable, disable, or remove installed copies",
            group: "Extensions",
            slashName: "extensions",
            action: { type: "show_extensions" },
        },
    });
    registry.registerCommand({
        ...EXTENSION_COMMAND,
        parse: (argumentsText) => {
            const tokenized = tokenizeExtensionManagerArguments(argumentsText);
            if ("error" in tokenized) {
                return { type: "command_error", message: tokenized.error };
            }
            const parsed = parseExtensionManagerCommand([
                "extension",
                ...tokenized.words,
            ]);
            if (parsed === undefined) {
                return {
                    type: "command_error",
                    message: `Usage: ${EXTENSION_COMMAND.usage}`,
                };
            }
            if ("error" in parsed) {
                return { type: "command_error", message: parsed.error };
            }
            return parsed.command.operation === "list"
                ? { type: "show_extensions" }
                : { type: "manage_extensions", command: parsed.command };
        },
        palette: {
            name: "extension",
            label: "Change an extension",
            description: "install or change managed extension state",
            group: "Extensions",
            slashName: "extension",
            action: { type: "prefill_composer", text: "/extension " },
        },
    });
    registry.registerCommand({
        ...PLUGIN_COMMAND,
        aliases: ["plugin", "customize"],
        parse: (argumentsText) => {
            if (argumentsText.length === 0) {
                return {
                    type: "run_extension",
                    command: PLUGIN_COMMAND.name,
                    invocationCommand: PLUGIN_BROWSER_COMMAND,
                    argumentsText: "",
                    source: PLUGIN_BROWSER_EXTENSION,
                    origin: "client",
                };
            }
            const tokenized = tokenizePluginManagerArguments(argumentsText);
            if ("error" in tokenized) {
                return { type: "command_error", message: tokenized.error };
            }
            const parsed = parsePluginManagerCommand([
                "plugin",
                ...tokenized.words,
            ], "/plugins");
            if (parsed === undefined) {
                return {
                    type: "command_error",
                    message: `Usage: ${PLUGIN_COMMAND.usage}`,
                };
            }
            if ("error" in parsed) {
                return { type: "command_error", message: parsed.error };
            }
            return { type: "manage_plugins", command: parsed.command };
        },
        palette: {
            name: "plugins",
            label: "Manage plugins",
            description: "browse definitions or change plugin state",
            group: "Extensions",
            slashName: "plugins",
            action: { type: "prefill_composer", text: "/plugins " },
        },
    });
    registry.registerCommand({
        ...DOCTOR_COMMAND,
        action: { type: "show_doctor" },
        palette: {
            name: "doctor",
            label: "Check process health",
            description: "find unrecognized hosts and sustained CPU",
            group: "Session",
            slashName: "doctor",
            action: { type: "show_doctor" },
        },
    });
    registry.registerCommand({
        ...RESET_COMMAND,
        action: { type: "show_reset" },
        palette: {
            name: "factory-reset",
            label: "Reset Vera",
            description: "move your data aside and restart on a working build",
            group: "Session",
            slashName: "factory-reset",
            action: { type: "show_reset" },
        },
    });
    registry.registerCommand({
        ...USAGE_COMMAND,
        action: { type: "open_usage" },
        palette: {
            name: "usage",
            label: "Open usage",
            description: "this machine's spend, tokens, and sessions",
            group: "Settings",
            slashName: "usage",
            action: { type: "open_usage" },
        },
    });
    registry.registerCommand({
        ...UPDATE_COMMAND,
        action: { type: "run_update" },
        palette: {
            name: "update",
            label: "Update Vera",
            description: "install the latest version and restart into it",
            group: "Session",
            slashName: "update",
            action: { type: "run_update" },
        },
    });
    registry.registerCommand({
        ...FAILURE_REPORT_COMMAND,
        action: { type: "write_failure_report" },
        palette: {
            name: "failure_report",
            label: "Write a model failure report",
            description: "summarise recorded model failures into a file",
            group: "Session",
            slashName: "failure-report",
            action: { type: "write_failure_report" },
        },
    });
    registry.registerCommand({
        ...RELOAD_EXTENSIONS_COMMAND,
        action: { type: "reload_client_extensions" },
        palette: {
            name: "reload_extensions",
            label: "Reload extensions in the TUI",
            description: "re-read extension code and client configuration",
            group: "Extensions",
            slashName: "reload-extensions",
            action: { type: "reload_client_extensions" },
        },
    });
    registry.registerCommand({
        ...MODELS_COMMAND,
        action: { type: "open_model_browse" },
        palette: {
            name: "models",
            label: "More models",
            description: "scores, prices, filters and sort across every model",
            group: "Settings",
            slashName: "models",
            action: { type: "open_model_browse" },
        },
    });
    for (
        const [name, label, description, destination] of [
            [
                "library",
                "Favorites",
                "add or remove models from your favorites",
                "model_shortlist",
            ],
            [
                "defaults",
                "Assign model defaults",
                "classifier, compaction and subagent models",
                "model_assignments",
            ],
            [
                "providers",
                "Configure providers",
                "sign in, or add an endpoint of your own",
                "provider",
            ],
        ] as const
    ) {
        registry.registerPaletteAction({
            name,
            label,
            description,
            group: "Settings",
            action: {
                type: "open_settings_destination",
                destination: { kind: destination },
            },
        });
    }
    registry.registerPaletteAction({
        name: "help",
        label: "Show keyboard shortcuts",
        description: "view hotkeys, shortcuts, and keyboard controls, including ctrl+p (control p)",
        group: "Settings",
        action: { type: "open_help", tab: "keys" },
    });
    registry.registerCommand({
        ...PALETTE_COMMAND,
        action: { type: "open_command_palette" },
    });
    registry.registerPaletteAction({
        name: "granted_permissions",
        label: "Review granted permissions",
        description: "see and revoke what you have approved",
        group: "Settings",
        action: { type: "open_preferences_list" },
    });
    for (const [utility, label, description] of [
        ["dials", "Dial strip", "stage agent and access together"],
        ["verify", "Verify favorites", "send real requests to check the models in your favorites"],
    ] as const) registry.registerPaletteAction({ name: utility, label, description, group: "Settings",
        action: { type: "open_model_utility", utility } });
    return registry;
}

function isReasoningEffort(value: string): boolean {
    return value.length > 0;
}

function isApprovalMode(value: string): boolean {
    return /^[a-z0-9][a-z0-9_-]*$/.test(value);
}
