import { JSDOM } from "jsdom";

export { JSDOM } from "jsdom";

const globals = [
    "window", "Window", "document", "navigator", "MutationObserver", "Node", "Element",
    "HTMLElement", "Document", "DocumentFragment", "Range", "DOMRect", "Event",
    "MouseEvent", "KeyboardEvent", "getComputedStyle", "requestAnimationFrame",
    "cancelAnimationFrame", "NodeFilter",
] as const;

export function installDOM(): () => void {
    const dom = new JSDOM("<!doctype html><html><body></body></html>", {
        pretendToBeVisual: true,
        url: "https://example.test/",
    });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const name of globals) {
        previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
        const value = dom.window[name];
        Object.defineProperty(globalThis, name, {
            configurable: true,
            writable: true,
            value: typeof value === "function" && ["getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"].includes(name)
                ? value.bind(dom.window)
                : value,
        });
    }
    const range = dom.window.Range.prototype;
    range.getBoundingClientRect = () => new dom.window.DOMRect();
    range.getClientRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
    dom.window.matchMedia = (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent() { return false; },
    });
    return () => {
        dom.window.close();
        for (const name of globals) {
            const descriptor = previous.get(name);
            if (descriptor) {
                Object.defineProperty(globalThis, name, descriptor);
            } else {
                Reflect.deleteProperty(globalThis, name);
            }
        }
    };
}
