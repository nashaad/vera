import type { ToolLoadingPatch, UnknownToolSetting } from "../../../../../../src/host/tool-settings.ts";
import { focusNextRemove } from "./focus.ts";
import { unknownDescription, unknownRemovePatch } from "./tool-settings-logic.ts";

export interface UnknownToolsProps {
    readonly unknown: readonly UnknownToolSetting[];
    readonly onSave: (patch: ToolLoadingPatch) => void;
}

// Entries in config.json that match no listed group or tool. Hidden when there are none.
export function UnknownTools({ unknown, onSave }: UnknownToolsProps) {
    if (unknown.length === 0) return null;
    return (
        <section className="tools-unknown" aria-label="Not found">
            <h2 className="tools-section-label">Not found</h2>
            {unknown.map((entry) => (
                <div key={`${entry.kind}:${entry.name}`} className="tools-row tools-unknown-row" data-unknown={entry.name}>
                    <div className="tools-name-cell">
                        <span className="tools-name tools-name-muted">{entry.name}</span>
                        <span className="tools-subtitle">{unknownDescription(entry)}</span>
                    </div>
                    <div className="tools-actions">
                        <button
                            type="button"
                            className="tools-remove"
                            aria-label={`Remove ${entry.name}`}
                            onClick={(event) => {
                                focusNextRemove(event.currentTarget);
                                onSave(unknownRemovePatch(entry));
                            }}
                        >
                            Remove
                        </button>
                    </div>
                </div>
            ))}
        </section>
    );
}
