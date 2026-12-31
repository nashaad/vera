import { useEffect, useRef, useState, type KeyboardEvent } from "react";

import { OverlaySheet } from "../overlays/OverlaySheet.tsx";
import { showToast } from "../overlays/toasts.ts";
import type { ProjectSummary } from "../protocol/projects.ts";
import { projectTitleProblem, renameProject } from "./rename.ts";
import { refreshPinnedProject, reloadProjects } from "./store.ts";

export interface RenameProjectDialogProps {
    readonly project: ProjectSummary;
    readonly onClose: () => void;
    readonly onProjectsChanged?: () => void;
}

export function RenameProjectDialog({
    project,
    onClose,
    onProjectsChanged = reloadProjects,
}: RenameProjectDialogProps) {
    const [title, setTitle] = useState(project.title);
    const [problem, setProblem] = useState<string | undefined>(undefined);
    const [saving, setSaving] = useState(false);
    const input = useRef<HTMLInputElement>(null);

    useEffect(() => {
        input.current?.select();
    }, []);

    const save = async (): Promise<void> => {
        if (saving) return;
        const invalid = projectTitleProblem(title);
        if (invalid !== undefined) {
            setProblem(invalid);
            return;
        }
        setSaving(true);
        setProblem(undefined);
        const result = await renameProject(project.id, title);
        if (!result.ok) {
            setSaving(false);
            setProblem(result.reason);
            return;
        }
        onProjectsChanged();
        // A pinned project outside the loaded pages keeps its own cached summary.
        refreshPinnedProject(project.id);
        showToast(`Renamed to ${result.title}`, "success");
        onClose();
    };

    const submitOnEnter = (event: KeyboardEvent<HTMLInputElement>): void => {
        if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        void save();
    };

    return (
        <OverlaySheet
            title="Rename the project"
            name="rename-project"
            holdFocus
            onClose={onClose}
            foot={
                <>
                    <button type="button" className="session-button" disabled={saving} onClick={onClose}>
                        Cancel
                    </button>
                    <button
                        type="button"
                        className="session-button session-button-primary"
                        disabled={saving}
                        aria-busy={saving || undefined}
                        onClick={() => void save()}
                    >
                        {saving ? "Saving…" : "Rename"}
                    </button>
                </>
            }
        >
            <label className="project-dialog-field">
                <span className="request-label">Name</span>
                <input
                    ref={input}
                    className="request-input"
                    type="text"
                    value={title}
                    disabled={saving}
                    onChange={(event) => {
                        setTitle(event.target.value);
                        setProblem(undefined);
                    }}
                    onKeyDown={submitOnEnter}
                />
            </label>
            {problem === undefined ? null : (
                <p className="session-notice session-notice-error" role="alert">{problem}</p>
            )}
        </OverlaySheet>
    );
}
