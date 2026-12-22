import type { OverrideSettingsPatch } from "../engine/model-settings.ts";
import type { ToolLoadingPatch, ToolSettings } from "./tool-settings.ts";

/** The levers a sessionless save takes: the session levers, plus `tool_loading`. */
export type HostOverrideSettingsPatch = OverrideSettingsPatch & {
    readonly toolLoading?: ToolLoadingPatch;
};

export interface ToolSettingsListRequest {
    readonly type: "list_tool_settings";
}

export interface ToolSettingsResponse {
    readonly type: "tool_settings";
    readonly settings: ToolSettings;
}
