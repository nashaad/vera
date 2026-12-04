import { NotesStore } from "../../../../extensions/notes/store.ts";
import type { SaveNoteInput } from "../../../../extensions/notes/types.ts";

interface SaveRequest {
    readonly path: string;
    readonly input: SaveNoteInput;
    readonly gate: SharedArrayBuffer;
}

interface SaveWorkerScope {
    onmessage: ((event: MessageEvent<SaveRequest>) => void) | null;
    postMessage(message: unknown): void;
    close(): void;
}

const scope = globalThis as unknown as SaveWorkerScope;

scope.onmessage = (event: MessageEvent<SaveRequest>) => {
    let store: NotesStore | undefined;
    try {
        store = NotesStore.open(event.data.path);
        const gate = new Int32Array(event.data.gate);
        scope.postMessage({ type: "ready" });
        Atomics.wait(gate, 0, 0);
        const result = store.save(event.data.input);
        store.close();
        store = undefined;
        scope.postMessage({ type: "saved", result });
    } catch (error) {
        scope.postMessage({ type: "error", message: String(error) });
    } finally {
        store?.close();
        scope.close();
    }
};
