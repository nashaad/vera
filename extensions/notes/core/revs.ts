import { applyPatch, createPatch, formatPatch, parsePatch } from "diff";

export interface RevisionSource {
    rev: number;
    text: string;
}

export interface ReverseRevision {
    rev: number;
    reversePatch: string;
}

export function createReversePatch(previousText: string, currentText: string): string {
    return createPatch("note", currentText, previousText);
}

export function rebuildRevision(
    source: RevisionSource,
    targetRev: number,
    revisions: Iterable<ReverseRevision>,
): string {
    if (!Number.isSafeInteger(source.rev) || !Number.isSafeInteger(targetRev)
        || targetRev < 1 || source.rev < targetRev) {
        throw new Error("Invalid revision range");
    }

    let text = source.text;
    let rev = source.rev;
    for (const revision of revisions) {
        if (rev === targetRev || revision.rev !== rev || typeof revision.reversePatch !== "string") {
            throw new Error("Invalid revision chain");
        }
        let patches;
        try {
            patches = parsePatch(revision.reversePatch);
            const patch = patches[0];
            if (patches.length !== 1 || !patch || patch.oldFileName !== "note"
                || patch.newFileName !== "note" || formatPatch(patch) !== revision.reversePatch) {
                throw new Error("Invalid patch");
            }
            const result = applyPatch(text, patch, { fuzzFactor: 0, autoConvertLineEndings: false });
            if (result === false) {
                throw new Error("Patch does not match");
            }
            text = result;
        } catch {
            throw new Error(`Invalid reverse patch at revision ${rev}`);
        }
        rev--;
    }
    if (rev !== targetRev) {
        throw new Error("Incomplete revision chain");
    }
    return text;
}
