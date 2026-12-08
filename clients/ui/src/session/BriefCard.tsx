import { FileIcon } from "../components/Icons.tsx";
import { briefBody, openableDescriptionPath } from "./brief.ts";
import type { ThreadBrief, UserBlock } from "./model.ts";

export const BRIEF_HEADING = "Brief from coordinator";

// A project thread's opening message from its coordinator. The chip opens the description with the system's default app, when the path is the description file.
export function BriefCard({ block, brief }: { readonly block: UserBlock; readonly brief: ThreadBrief }) {
    const path = openableDescriptionPath(brief);
    return (
        <div className="brief-card" data-find-entry={block.entryId}>
            <div className="brief-card-heading">{BRIEF_HEADING}</div>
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
