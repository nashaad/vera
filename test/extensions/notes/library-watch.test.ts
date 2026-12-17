import { afterEach, beforeEach, expect, test } from "bun:test";
import { installDOM } from "../../dom.ts";
import { LibraryWatch } from "../../../extensions/notes/browser/library-watch.ts";
import type { NotesApi } from "../../../extensions/notes/browser/api.ts";

let restore: () => void;

beforeEach(() => {
    restore = installDOM();
});

afterEach(() => restore());

function setVisibility(state: "visible" | "hidden"): void {
    Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
}

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test("the library watch reports a moved marker only while the page is visible", async () => {
    let version = 3;
    const reads: string[] = [];
    const api = {
        library: async (action: string) => {
            reads.push(action);
            return version;
        },
    } as unknown as NotesApi;
    let changes = 0;
    const watch = new LibraryWatch(api, document.createElement("div"), () => changes++, 20);
    await pause(10);
    expect(changes).toBe(0);
    version = 4;
    await pause(50);
    expect(changes).toBe(1);
    setVisibility("hidden");
    const hiddenReads = reads.length;
    version = 5;
    await pause(60);
    expect(reads.length).toBe(hiddenReads);
    expect(changes).toBe(1);
    setVisibility("visible");
    await pause(10);
    expect(changes).toBe(2);
    watch.stop();
    version = 6;
    await pause(50);
    expect(changes).toBe(2);
    expect(new Set(reads)).toEqual(new Set(["marker"]));
});
