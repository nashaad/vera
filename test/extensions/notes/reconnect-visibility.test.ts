import { expect, test } from "bun:test";
import { observeReconnectVisibility, subscribeReconnect } from "../../../extensions/notes/browser/reconnect-events.ts";

test("@core reconnect listeners tolerate minimal browser globals", () => {
    const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    const oldDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
    Object.defineProperty(globalThis, "window", { configurable: true, value: {} });
    Object.defineProperty(globalThis, "document", { configurable: true, value: {} });
    try {
        const unsubscribe = subscribeReconnect(() => {}, true);
        expect(() => unsubscribe()).not.toThrow();
    } finally {
        if (oldWindow) Object.defineProperty(globalThis, "window", oldWindow); else Reflect.deleteProperty(globalThis, "window");
        if (oldDocument) Object.defineProperty(globalThis, "document", oldDocument); else Reflect.deleteProperty(globalThis, "document");
    }
});

test("reconnect visibility requires an intersecting, nonempty visible page", () => {
    const oldDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
    const oldObserver = Object.getOwnPropertyDescriptor(globalThis, "IntersectionObserver");
    const bounds = { width: 100, height: 100 };
    const element = { getBoundingClientRect: () => bounds };
    const doc = Object.assign(new EventTarget(), { visibilityState: "visible", documentElement: element });
    let notify!: (isIntersecting: boolean) => void;
    let disconnected = false;
    class Observer {
        constructor(callback: (entries: { target: object; isIntersecting: boolean }[]) => void) {
            notify = isIntersecting => callback([{ target: element, isIntersecting }]);
        }
        observe(): void {}
        disconnect(): void { disconnected = true; }
    }
    Object.defineProperty(globalThis, "document", { configurable: true, value: doc });
    Object.defineProperty(globalThis, "IntersectionObserver", { configurable: true, value: Observer });
    try {
        let changes = 0;
        const visibility = observeReconnectVisibility(() => { changes++; });
        expect(visibility.visible()).toBe(false);
        notify(true);
        expect(changes).toBe(1);
        expect(visibility.visible()).toBe(true);
        bounds.width = 0;
        expect(visibility.visible()).toBe(false);
        bounds.width = 100;
        doc.visibilityState = "hidden";
        expect(visibility.visible()).toBe(false);
        doc.visibilityState = "visible";
        notify(false);
        expect(visibility.visible()).toBe(false);
        visibility.stop();
        expect(disconnected).toBe(true);
    } finally {
        if (oldDocument) Object.defineProperty(globalThis, "document", oldDocument); else Reflect.deleteProperty(globalThis, "document");
        if (oldObserver) Object.defineProperty(globalThis, "IntersectionObserver", oldObserver); else Reflect.deleteProperty(globalThis, "IntersectionObserver");
    }
});
