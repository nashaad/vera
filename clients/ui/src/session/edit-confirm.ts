// Whether saving an edited message asks before it rewinds. Kept in this window's storage; asked unless switched off.
const STORAGE_KEY = "vera.edit-confirm";

type EditConfirmStorage = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): EditConfirmStorage | undefined {
    try {
        return window.localStorage;
    } catch {
        return undefined;
    }
}

export function readEditConfirmation(storage: EditConfirmStorage | undefined = defaultStorage()): boolean {
    try {
        return storage?.getItem(STORAGE_KEY) !== "off";
    } catch {
        return true;
    }
}

export function storeEditConfirmation(ask: boolean, storage: EditConfirmStorage | undefined = defaultStorage()): void {
    try {
        storage?.setItem(STORAGE_KEY, ask ? "on" : "off");
    } catch {
        // Storage can be unavailable in a sandboxed renderer; the confirmation stays on.
    }
}
