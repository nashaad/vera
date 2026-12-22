import type { ToolLoadingPatch, ToolSettingsTool } from "../../../../../../src/host/tool-settings.ts";
import { tokenCount } from "../../../session/notices.ts";
import { ToolValueMenu, type MenuChoice } from "./ToolValueMenu.tsx";
import { focusRowMenu } from "./focus.ts";
import { isBlocked, isSent, menuOptionLabel, toolButtonValue, toolPickPatch, toolReason, valueLabel, type ToolMenuPick } from "./tool-settings-logic.ts";

const TOOL_CHOICES: readonly MenuChoice<ToolMenuPick>[] = [
    { value: "group", label: menuOptionLabel("group") },
    { value: "always", label: menuOptionLabel("always") },
    { value: "on_demand", label: menuOptionLabel("on_demand") },
    { value: "off", label: menuOptionLabel("off") },
];

// On demand is offered only when the group's tools can load when needed.
function toolChoices(canBeOnDemand: boolean): readonly MenuChoice<ToolMenuPick>[] {
    return canBeOnDemand ? TOOL_CHOICES : TOOL_CHOICES.filter((choice) => choice.value !== "on_demand");
}

export interface ToolRowProps {
    readonly tool: ToolSettingsTool;
    readonly canBeOnDemand: boolean;
    readonly onSave: (patch: ToolLoadingPatch) => void;
}

export function ToolRow({ tool, canBeOnDemand, onSave }: ToolRowProps) {
    const blocked = isBlocked(tool);
    const reason = toolReason(tool);
    const hasSetting = tool.setting !== undefined;
    return (
        <div className="tools-row tools-tool-row" data-tool={tool.name}>
            <div className="tools-name-cell">
                <span className="tools-tool-name">{tool.name}</span>
                {hasSetting ? <span className="tools-dot" aria-hidden="true" /> : null}
                {reason === undefined ? null : <span className="tools-subtitle">{reason}</span>}
            </div>
            <span className="tools-count" />
            <span className="tools-tokens">{isSent(tool) ? tokenCount(tool.estimatedTokens) : ""}</span>
            <div className="tools-actions">
                {hasSetting ? (
                    <button
                        type="button"
                        className="tools-reset"
                        aria-label={`Reset ${tool.name}`}
                        onClick={(event) => {
                            focusRowMenu(event.currentTarget);
                            onSave(toolPickPatch(tool, "group"));
                        }}
                    >
                        Reset
                    </button>
                ) : null}
                <ToolValueMenu
                    label={`Setting for ${tool.name}`}
                    buttonText={valueLabel(toolButtonValue(tool))}
                    choices={toolChoices(canBeOnDemand)}
                    checked={tool.setting ?? "group"}
                    disabled={blocked}
                    onPick={(pick) => onSave(toolPickPatch(tool, pick))}
                />
            </div>
        </div>
    );
}
