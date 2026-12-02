import { FileDiff } from "@pierre/diffs/react";
import { parseDiffFromFile, type FileDiffMetadata } from "@pierre/diffs";
import { useMemo } from "react";

import { WarningIcon } from "../components/Icons.tsx";
import { OverlaySheet } from "../overlays/OverlaySheet.tsx";
import { diffOptions } from "../session/diff/pierreOptions.ts";

// jsdiff runs on the renderer thread and can degrade or throw on pathological pairs.
export const MAX_COMPARE_CHARS = 1_000_000;

export interface CloseDirtyFilesSheetProps {
    readonly labels: readonly string[];
    readonly busy: boolean;
    readonly error?: string;
    readonly onSave: () => void;
    readonly onDiscard: () => void;
    readonly onCancel: () => void;
    readonly onCompare?: () => void;
}

export function closeDirtyFilesText(count: number): string {
    return count === 1
        ? "This file has changes that are not saved."
        : `${count} files have changes that are not saved.`;
}

export function CloseDirtyFilesSheet({ labels, busy, error, onSave, onDiscard, onCancel, onCompare }: CloseDirtyFilesSheetProps) {
    return (
        <OverlaySheet
            title={labels.length === 1 ? "Close file?" : "Close files?"}
            Icon={WarningIcon}
            onClose={onCancel}
            name="close-dirty-files"
            prompt
            foot={(
                <>
                    <div className="session-sheet-foot-row">
                        <button type="button" className="session-button" onClick={onCancel} disabled={busy}>Cancel</button>
                        <button type="button" className="session-button" onClick={onDiscard} disabled={busy}>Discard</button>
                        {onCompare === undefined ? null : <button type="button" className="session-button" onClick={onCompare} disabled={busy}>Compare with Disk</button>}
                        <button type="button" className="button-primary session-sheet-action" onClick={onSave} disabled={busy}>{busy ? "Saving…" : "Save"}</button>
                    </div>
                </>
            )}
        >
            <p>{closeDirtyFilesText(labels.length)}</p>
            <ul className="file-draft-list">
                {labels.map((label) => <li key={label}>{label}</li>)}
            </ul>
            {error === undefined ? null : <p className="file-preview-note" role="alert">{error}</p>}
        </OverlaySheet>
    );
}

export interface CompareWithDiskSheetProps {
    readonly path: string;
    readonly label: string;
    readonly diskText: string;
    readonly draftText: string;
    readonly onClose: () => void;
}

export function CompareWithDiskSheet({ path, label, diskText, draftText, onClose }: CompareWithDiskSheetProps) {
    const diff = useMemo<FileDiffMetadata | undefined>(() => {
        if (diskText.length + draftText.length > MAX_COMPARE_CHARS) return undefined;
        try {
            return parseDiffFromFile(
                { name: path, contents: diskText },
                { name: path, contents: draftText },
            );
        } catch {
            return undefined;
        }
    }, [path, diskText, draftText]);
    return (
        <OverlaySheet title={`Compare ${label} with Disk`} onClose={onClose} name="compare-with-disk" wide>
            {diff === undefined ? <div className="file-compare file-compare--fallback">
                <p>This difference is too large to show here.</p>
                <p className="file-preview-note">Your draft is still open in the editor and has not been changed.</p>
            </div> : <div className="file-compare">
                <FileDiff
                    fileDiff={diff}
                    options={{
                        ...diffOptions("unified", "wrap"),
                        enableLineSelection: false,
                        enableGutterUtility: false,
                    }}
                />
            </div>}
        </OverlaySheet>
    );
}
