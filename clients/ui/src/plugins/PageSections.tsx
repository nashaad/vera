import type { ReactNode } from "react";

import { ChevronRightIcon } from "../components/Icons.tsx";
import { FolderPicker, type FolderChoice } from "./FolderPicker.tsx";
import type { PluginPageSection, SectionId, SectionRow } from "./sections.ts";

interface PageSectionsProps {
    readonly sections: readonly PluginPageSection[];
    readonly opened: ReadonlySet<SectionId>;
    readonly onToggle: (id: SectionId) => void;
    // Chosen from the folder section's heading.
    readonly folder: FolderChoice | undefined;
    readonly renderRow: (row: SectionRow) => ReactNode;
}

export function PageSections({ sections, opened, onToggle, folder, renderRow }: PageSectionsProps) {
    return sections.map((section) => {
        const expanded = opened.has(section.id);
        const label = expanded ? "Show less" : `Show all ${section.total}`;
        return (
            <section key={section.id} className="plugin-section" data-section={section.id}>
                {section.heading === undefined ? null : (
                    <div className="plugin-section-head">
                        <h2>{section.heading}</h2>
                        {section.id === "folder" && folder !== undefined ? <FolderPicker {...folder} /> : null}
                        {section.canExpand ? (
                            <button
                                type="button"
                                className="plugin-section-more"
                                aria-expanded={expanded}
                                aria-label={label}
                                title={label}
                                onClick={() => onToggle(section.id)}
                            >
                                <ChevronRightIcon />
                            </button>
                        ) : null}
                    </div>
                )}
                {section.emptyLine === undefined ? null : <p className="plugin-section-note">{section.emptyLine}</p>}
                <div className="plugins-rows">{section.rows.map(renderRow)}</div>
            </section>
        );
    });
}
