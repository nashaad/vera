import { useState } from "react";

import type { ToolLoadingPatch, ToolSettingsTool } from "../../../../../../src/host/tool-settings.ts";
import { ToolRow } from "./ToolRow.tsx";
import { TOOL_PAGE_SIZE } from "./tool-settings-logic.ts";

export interface ToolToolsProps {
    readonly groupName: string;
    readonly tools: readonly ToolSettingsTool[];
    readonly canBeOnDemand: boolean;
    readonly onSave: (patch: ToolLoadingPatch) => void;
}

// Mounted only while its group is open, so closing the group releases its rows and the page size.
export function ToolTools({ groupName, tools, canBeOnDemand, onSave }: ToolToolsProps) {
    const [shown, setShown] = useState(TOOL_PAGE_SIZE);
    const more = tools.length - shown;
    return (
        <div className="tools-group-tools">
            {tools.slice(0, shown).map((tool) => (
                <ToolRow key={tool.name} tool={tool} canBeOnDemand={canBeOnDemand} onSave={onSave} />
            ))}
            {more > 0 ? (
                <button type="button" className="tools-show-more" aria-label={`Show more ${groupName} tools`} onClick={() => setShown(shown + TOOL_PAGE_SIZE)}>
                    Show more
                </button>
            ) : null}
        </div>
    );
}
