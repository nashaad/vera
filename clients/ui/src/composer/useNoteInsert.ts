import { useLayoutEffect, useRef, type RefObject } from "react";

import type { DesktopBridge } from "../protocol/bridge.ts";
import { insertReference, noteReference } from "./note-reference.ts";

export const NOTE_UNAVAILABLE = "Could not read that note, so it was not added.";

interface NoteInsertOptions {
    readonly input: RefObject<HTMLTextAreaElement | null>;
    readonly text: string;
    readonly setText: (text: string) => void;
    readonly previewNote: DesktopBridge["previewNote"];
    readonly setNotice: (notice: string) => void;
}

// The reference is written with execCommand so the textarea's own undo stack records it, and Cmd+Z
// removes only the reference. Where the browser refuses the command, the text goes through state.
export function useNoteInsert({ input, text, setText, previewNote, setNotice }: NoteInsertOptions): (noteId: string) => void {
    const pendingCaret = useRef<number | undefined>(undefined);
    const latestText = useRef(text);
    latestText.current = text;
    useLayoutEffect(() => {
        const at = pendingCaret.current;
        if (at === undefined) return;
        pendingCaret.current = undefined;
        input.current?.setSelectionRange(at, at);
    }, [text, input]);

    return (noteId) => {
        const box = input.current;
        const start = box?.selectionStart ?? Number.POSITIVE_INFINITY;
        const end = box?.selectionEnd ?? Number.POSITIVE_INFINITY;
        void previewNote(noteId).then((result) => {
            if (!result.ok) { setNotice(NOTE_UNAVAILABLE); return; }
            const current = input.current?.value ?? latestText.current;
            const next = insertReference(current, start, end, noteReference(result.title, noteId));
            if (box !== null && input.current === box) {
                box.focus();
                box.setSelectionRange(next.from, next.to);
                if (document.execCommand("insertText", false, next.inserted)) return;
            }
            pendingCaret.current = next.caret;
            setText(next.text);
            input.current?.focus();
        }, () => setNotice(NOTE_UNAVAILABLE));
    };
}
