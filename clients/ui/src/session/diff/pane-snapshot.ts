import type { FileDiffMetadata } from "@pierre/diffs";

import { PaneSnapshot } from "../../views/pane-context-snapshot.ts";
import type { PaneContextItem } from "../../composer/pane-context.ts";

export interface DiffSnapshotFile {
    readonly path: string;
    readonly status?: string;
    readonly previousPath?: string;
    readonly collapsed: boolean;
    readonly diffs: readonly { readonly diff: FileDiffMetadata; readonly cut: boolean }[];
    readonly unavailable?: string;
}

export function diffPaneSnapshot(label: string, files: readonly DiffSnapshotFile[], note?: string): Extract<PaneContextItem, { readonly kind: "text" }> | undefined {
    if (files.length === 0) return undefined;
    const snapshot = new PaneSnapshot(label);
    snapshot.add("Loaded diff hunks, expanded context excluded.\n");
    if (note !== undefined) snapshot.add(`${note}\n`);
    for (const file of files) {
        snapshot.add(`\nFile: ${file.path}${file.status === undefined ? "" : ` (${file.status})`}\n`);
        if (file.previousPath !== undefined) snapshot.add(`Previous path: ${file.previousPath}\n`);
        if (file.collapsed) {
            snapshot.add("Collapsed, hunks excluded.\n");
            continue;
        }
        if (file.unavailable !== undefined) snapshot.add(`${file.unavailable}\n`);
        for (const { diff, cut } of file.diffs) {
            if (cut) snapshot.add("Diff is limited to its first loaded lines.\n");
            for (const hunk of diff.hunks) {
                const spec = hunk.hunkSpecs ?? `@@ -${hunk.deletionStart},${hunk.deletionCount} +${hunk.additionStart},${hunk.additionCount} @@`;
                snapshot.add(spec.endsWith("\n") ? spec : `${spec}\n`);
                for (const content of hunk.hunkContent) {
                    if (content.type === "context") {
                        for (let i = 0; i < content.lines; i += 1) addLine(snapshot, " ", diff.additionLines[content.additionLineIndex + i]);
                    } else {
                        for (let i = 0; i < content.deletions; i += 1) addLine(snapshot, "-", diff.deletionLines[content.deletionLineIndex + i]);
                        for (let i = 0; i < content.additions; i += 1) addLine(snapshot, "+", diff.additionLines[content.additionLineIndex + i]);
                    }
                }
            }
        }
    }
    return snapshot.item();
}

function addLine(snapshot: PaneSnapshot, prefix: string, line: string | undefined): void {
    if (line === undefined) throw new Error("Could not read a loaded diff line.");
    snapshot.add(`${prefix}${line.endsWith("\n") ? line : `${line}\n`}`);
}
