import { useDropTarget, type DropTarget } from "../workbench/drag.tsx";
import { isNoteDrag } from "./note-reference.ts";

// Takes note drags before the pane under the chat does, so dropping on the chat never opens the note.
// The note is reported only while enabled; a disabled chat still swallows the drop.
export function useNoteDrop(id: string, enabled: boolean, onNote: (noteId: string) => void): DropTarget {
    return useDropTarget({
        id,
        accepts: isNoteDrag,
        onDrop: (payload) => {
            if (enabled && payload.kind === "item") onNote(payload.id);
        },
    });
}
