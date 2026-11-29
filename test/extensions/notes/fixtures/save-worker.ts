import { NotesStore } from "../../../../extensions/notes/store.ts";
import type { SaveNoteInput } from "../../../../extensions/notes/types.ts";

interface SaveRequest {
    readonly path: string;
    readonly input: SaveNoteInput;
    readonly gate: SharedArrayBuffer;
}

self.onmessage = (event: MessageEvent<SaveRequest>) => {
    let store: NotesStore | undefined;
    try {
        store = NotesStore.open(event.data.path);
        const gate = new Int32Array(event.data.gate);
        self.postMessage({ type: "ready" });
        Atomics.wait(gate, 0, 0);
        const result = store.save(event.data.input);
        store.close();
        store = undefined;
        self.postMessage({ type: "saved", result });
    } catch (error) {
        self.postMessage({ type: "error", message: String(error) });
    } finally {
        store?.close();
        self.close();
    }
};
