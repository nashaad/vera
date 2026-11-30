import { NotesStore } from "../../../../extensions/notes/store.ts";

interface BlockIdWorkerScope {
    onmessage: ((event: MessageEvent<{ path: string; id: string; barrier: SharedArrayBuffer }>) => void) | null;
    postMessage(message: unknown): void;
    close(): void;
}

const scope = globalThis as unknown as BlockIdWorkerScope;

scope.onmessage = (event) => {
    const store = NotesStore.open(event.data.path);
    try {
        const barrier = new Int32Array(event.data.barrier);
        Atomics.add(barrier, 0, 1);
        Atomics.notify(barrier, 0);
        while (Atomics.load(barrier, 1) === 0) Atomics.wait(barrier, 1, 0);
        scope.postMessage({ result: store.blockId({ id: event.data.id, baseRev: 1, paragraph: 0, author: "editor:crow" }) });
    } catch (error) {
        scope.postMessage({ error: String(error) });
    } finally {
        store.close();
        scope.close();
    }
};
