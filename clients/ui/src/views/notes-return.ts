import { NOTES_SELECTION_CHANNEL, validNoteId, type NotesSelectionValue } from "../../../../extensions/notes/desktop-placement.ts";

const SELECTION_KEY = "vera.desktop.notes.selection";
const MAX_RECORD_LENGTH = 1024;

interface Selection {
    readonly frame: string;
    readonly id: string | null;
}

function readSelection(storage: Storage): Selection | undefined {
    try {
        const text = storage.getItem(SELECTION_KEY);
        if (text === null || text.length > MAX_RECORD_LENGTH) return undefined;
        const value: unknown = JSON.parse(text);
        if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
        const { frame, id } = value as Record<string, unknown>;
        if (typeof frame !== "string" || frame.length === 0 || frame.length > 128) return undefined;
        return id === null || validNoteId(id) ? { frame, id } : undefined;
    } catch {
        return undefined;
    }
}

function saveSelection(storage: Storage, selection: Selection): void {
    try { storage.setItem(SELECTION_KEY, JSON.stringify(selection)); } catch {}
}

function removeSelection(storage: Storage): void {
    try { storage.removeItem(SELECTION_KEY); } catch {}
}

export function listenForNotesSelection(
    target: Window,
    frame: HTMLIFrameElement,
    frameName: string,
    origin: string,
    isCenter: () => boolean,
): () => void {
    const receive = (event: MessageEvent): void => {
        if (event.source !== frame.contentWindow || event.origin !== origin) return;
        const message: unknown = event.data;
        if (message === null || typeof message !== "object" || Array.isArray(message)) return;
        const data = message as Record<string, unknown>;
        if (data.channel !== NOTES_SELECTION_CHANNEL || data.frame !== frameName) return;
        try {
            const session = target.sessionStorage;
            const durable = target.localStorage;
            if (data.kind === "restore" && isCenter()) {
                const selection = readSelection(session) ?? readSelection(durable);
                const reply: NotesSelectionValue = { channel: NOTES_SELECTION_CHANNEL, frame: frameName, kind: "restored", id: selection?.id ?? null };
                frame.contentWindow?.postMessage(reply, origin);
            } else if (data.kind === "selection" && isCenter() && (data.id === null || validNoteId(data.id))) {
                const previous = readSelection(session);
                const persistent = readSelection(durable);
                const selection: Selection = { frame: frameName, id: data.id };
                saveSelection(session, selection);
                if (selection.id !== null) saveSelection(durable, selection);
                else if (persistent?.frame === frameName || persistent?.frame === previous?.frame) removeSelection(durable);
            } else if (data.kind === "release" && !isCenter()) {
                const previous = readSelection(session);
                if (previous?.frame !== frameName) return;
                saveSelection(session, { frame: frameName, id: null });
                if (readSelection(durable)?.frame === frameName) removeSelection(durable);
            }
        } catch {}
    };
    target.addEventListener("message", receive);
    return () => target.removeEventListener("message", receive);
}
