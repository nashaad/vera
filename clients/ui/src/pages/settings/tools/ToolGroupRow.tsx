import type { ToolLoadingValue } from "../../../../../../src/config/tool-loading.ts";
import type { ToolLoadingPatch, ToolSettingsGroup, ToolSettingsTool } from "../../../../../../src/host/tool-settings.ts";
import { ChevronRightIcon } from "../../../components/Icons.tsx";
import { tokenCount } from "../../../session/notices.ts";
import { ToolValueMenu, type MenuChoice } from "./ToolValueMenu.tsx";
import { ToolTools } from "./ToolTools.tsx";
import { focusRowMenu } from "./focus.ts";
import {
    groupHasSetting,
    groupMenuValue,
    groupNotes,
    groupPickPatch,
    groupResetPatch,
    sentTokens,
    sentTools,
    toolCountLabel,
    valueLabel,
    type MenuValue,
} from "./tool-settings-logic.ts";

const GROUP_CHOICES: readonly MenuChoice<ToolLoadingValue>[] = [
    { value: "always", label: valueLabel("always") },
    { value: "off", label: valueLabel("off") },
];

export interface ToolGroupRowProps {
    readonly group: ToolSettingsGroup;
    /** The tools to list when open; the whole group unless a search narrows it. */
    readonly tools: readonly ToolSettingsTool[];
    readonly open: boolean;
    readonly onToggle: () => void;
    readonly onSave: (patch: ToolLoadingPatch) => void;
}

function checkedValue(value: MenuValue): ToolLoadingValue | undefined {
    return value === "always" || value === "off" ? value : undefined;
}

export function ToolGroupRow({ group, tools, open, onToggle, onSave }: ToolGroupRowProps) {
    const value = groupMenuValue(group);
    const notes = groupNotes(group);
    const hasSetting = groupHasSetting(group);
    const name = group.connected ? (
        <button type="button" className="tools-toggle" aria-expanded={open} onClick={onToggle}>
            <ChevronRightIcon className={open ? "tools-chevron" : "tools-chevron tools-chevron-closed"} />
            <span className="tools-name">{group.name}</span>
        </button>
    ) : (
        <span className="tools-name tools-name-without-arrow">{group.name}</span>
    );
    return (
        <div className="tools-group" data-group={group.key}>
            <div className="tools-row tools-group-row">
                <div className="tools-name-cell">
                    {name}
                    {hasSetting ? <span className="tools-dot" aria-hidden="true" /> : null}
                    {group.kind === "mcp" ? <span className="tools-subtitle">MCP server</span> : null}
                    {notes.map((note) => <span key={note} className="tools-subtitle">{note}</span>)}
                </div>
                {group.connected ? (
                    <>
                        <span className="tools-count">{toolCountLabel(sentTools(group).length)}</span>
                        <span className="tools-tokens">{tokenCount(sentTokens(group))}</span>
                    </>
                ) : (
                    <span className="tools-unconnected">Not connected</span>
                )}
                <div className="tools-actions">
                    {hasSetting ? (
                        <button
                            type="button"
                            className="tools-reset"
                            aria-label={`Reset ${group.name}`}
                            onClick={(event) => {
                                focusRowMenu(event.currentTarget);
                                onSave(groupResetPatch(group));
                            }}
                        >
                            Reset
                        </button>
                    ) : null}
                    <ToolValueMenu
                        label={`Setting for ${group.name}`}
                        buttonText={valueLabel(value)}
                        choices={GROUP_CHOICES}
                        checked={checkedValue(value)}
                        onPick={(pick) => onSave(groupPickPatch(group.key, pick))}
                    />
                </div>
            </div>
            {open && group.connected ? <ToolTools groupName={group.name} tools={tools} onSave={onSave} /> : null}
        </div>
    );
}
