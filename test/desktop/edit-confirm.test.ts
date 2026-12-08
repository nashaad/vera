import { expect, test } from "bun:test";

import { readEditConfirmation, storeEditConfirmation } from "../../clients/ui/src/session/edit-confirm.ts";
import { editEnterAction } from "../../clients/ui/src/session/message-action-rules.ts";

function memoryStorage(initial?: string) {
    const items = new Map<string, string>(initial === undefined ? [] : [["vera.edit-confirm", initial]]);
    return { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value) };
}

test("the edit confirmation is on until the window turns it off, and the choice is read back", () => {
    const storage = memoryStorage();
    expect(readEditConfirmation(storage)).toBe(true);
    storeEditConfirmation(false, storage);
    expect(readEditConfirmation(storage)).toBe(false);
    storeEditConfirmation(true, storage);
    expect(readEditConfirmation(storage)).toBe(true);
});

test("an unreadable or unexpected stored value keeps the edit confirmation on", () => {
    expect(readEditConfirmation(memoryStorage("maybe"))).toBe(true);
    expect(readEditConfirmation(undefined)).toBe(true);
    expect(readEditConfirmation({ getItem: () => { throw new Error("blocked"); }, setItem: () => undefined })).toBe(true);
    expect(() => storeEditConfirmation(false, { getItem: () => null, setItem: () => { throw new Error("blocked"); } })).not.toThrow();
});

test("Enter submits only when the edit can be saved, and Shift+Enter adds a line", () => {
    expect(editEnterAction({ shift: false, composing: false, ready: true })).toBe("submit");
    expect(editEnterAction({ shift: false, composing: false, ready: false })).toBe("none");
    expect(editEnterAction({ shift: true, composing: false, ready: true })).toBe("passthrough");
    expect(editEnterAction({ shift: false, composing: true, ready: true })).toBe("passthrough");
});
