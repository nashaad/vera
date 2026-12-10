import { useState } from "react";

import { ChevronDownIcon, ChevronRightIcon, FileIcon } from "../components/Icons.tsx";
import { briefBody, openableDescriptionPath } from "./brief.ts";
import type { ThreadBrief, UserBlock } from "./model.ts";

export const BRIEF_HEADING = "Brief from coordinator";

// A project thread's opening message from its coordinator. The chip opens the description with
// the system's default app, when the path is the description file. A thread that opens with a
// forwarded person message shows the brief as a collapsed line; older threads keep the card.
export function BriefCard({ block, brief, collapsed = false }: {
    readonly block: UserBlock;
    readonly brief: ThreadBrief;
    readonly collapsed?: boolean;
}) {
    const [open, setOpen] = useState(false);
    const path = openableDescriptionPath(brief);
    if (collapsed && !open) {
        return (
            <div data-find-entry={block.entryId}>
                <button
                    type="button"
                    className="brief-card-line"
                    aria-expanded={false}
                    onClick={() => setOpen(true)}
                >
                    <ChevronRightIcon />
                    <span>{BRIEF_HEADING}</span>
                </button>
                {/* Kept in the DOM so find still sees the collapsed text; the style clips it out of sight. */}
                <span className="brief-card-find-text">{briefBody(block.text, brief)}</span>
            </div>
        );
    }
    return (
        <div className="brief-card" data-find-entry={block.entryId}>
            {collapsed ? (
                <button
                    type="button"
                    className="brief-card-heading brief-card-heading-toggle"
                    aria-expanded={true}
                    onClick={() => setOpen(false)}
                >
                    <ChevronDownIcon />
                    <span>{BRIEF_HEADING}</span>
                </button>
            ) : (
                <div className="brief-card-heading">{BRIEF_HEADING}</div>
            )}
            <div className="brief-card-text">{briefBody(block.text, brief)}</div>
            {path === undefined ? null : (
                <button
                    type="button"
                    className="brief-card-chip"
                    title={path}
                    aria-label="Open project description"
                    onClick={() => { void window.veraDesktop?.openFile(path); }}
                >
                    <FileIcon />
                    <span>Project description</span>
                </button>
            )}
        </div>
    );
}
