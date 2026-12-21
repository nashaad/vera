import { useEffect, useRef } from "react";

export interface TaskPreviewTarget {
    // The task now in the temporary right-pane tab.
    readonly shown: string | undefined;
    // Returns false, and opens nothing, when the right pane cannot show a task.
    readonly open: (taskId: string) => boolean;
}

export interface TaskOpeningOptions {
    readonly onOpenTask: (id: string) => void;
    readonly taskPreview?: TaskPreviewTarget;
    readonly openInRightPane: boolean;
}

// Returns the opener for list rows: the right pane when the setting is on and it can show the task,
// otherwise the same opener the page had before.
export function useTaskOpening({ onOpenTask, taskPreview, openInRightPane }: TaskOpeningOptions): (id: string) => void {
    const pressed = useFocusAfterPreview(taskPreview?.shown);
    return (id) => {
        pressed.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const previewed = openInRightPane && taskPreview?.open(id) === true;
        if (!previewed) onOpenTask(id);
    };
}

// When the preview closes and focus went with it, focus goes back to the row that opened it.
// A pressed row counts only once its task is shown: unsaved text can keep the earlier preview open.
export function useFocusAfterPreview(shown: string | undefined) {
    const pressed = useRef<HTMLElement | null>(null);
    const openedFrom = useRef<HTMLElement | null>(null);
    useEffect(() => {
        if (shown !== undefined) {
            openedFrom.current = pressed.current;
            return;
        }
        if (document.activeElement === document.body) openedFrom.current?.focus();
        openedFrom.current = null;
    }, [shown]);
    return pressed;
}
