import { afterEach, expect, test } from "bun:test";
import type { NotesApi } from "../../../extensions/notes/browser/api.ts";

let changeTop = 100;
class Element {
    className = "";
    type = "";
    disabled = false;
    children: Element[] = [];
    parent: Element | undefined;
    scrollTop = 0;
    clientHeight = 300;
    top = 0;
    bottom = 300;
    attributes = new Map<string, string>();
    listeners = new Map<string, () => void>();
    onclick: (() => void) | null = null;
    private value = "";
    constructor(readonly tagName: string) {
        if (tagName === "ins" || tagName === "del") { this.top = changeTop; this.bottom = changeTop + 20; }
    }
    set textContent(value: string) { this.value = value; this.children = []; }
    get textContent(): string { return this.value + this.children.map(child => child.textContent).join(""); }
    append(...children: Element[]): void { for (const child of children) child.parent = this; this.children.push(...children); }
    replaceChildren(...children: Element[]): void { this.value = ""; this.children = []; this.append(...children); }
    remove(): void { if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this); }
    querySelector(selector: string): Element | null { return this.children.find(child => selector.split(", ").includes(child.tagName)) ?? null; }
    getBoundingClientRect(): { top: number; bottom: number } { return { top: this.top, bottom: this.bottom }; }
    setAttribute(name: string, value: string): void { this.attributes.set(name, value); }
    removeAttribute(name: string): void { this.attributes.delete(name); }
    addEventListener(name: string, callback: () => void): void { this.listeners.set(name, callback); }
    click(): void { if (!this.disabled) { this.onclick?.(); this.listeners.get("click")?.(); } }
}
const globals = globalThis as unknown as { document: unknown };
const originalDocument = globals.document;
afterEach(() => { globals.document = originalDocument; });
const tick = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

test("history scrolls only changes outside the detail viewport", async () => {
    globals.document = { createElement: (tag: string) => new Element(tag) };
    const { HistoryView } = await import("../../../extensions/notes/browser/history-view.ts");
    let unchanged = false;
    const api = {
        history: async () => ({ revisions: [2, 1].map(rev => ({ rev, author: "crow", kind: "save", createdAt: 0 })), next_before: null }),
        revision: async (_id: string, rev: number) => ({ text: unchanged ? "same" : rev === 2 ? "new" : "old" }),
    } as unknown as NotesApi;
    changeTop = 100;
    const view = new HistoryView(api, "n", async () => {});
    view.open();
    await tick();
    const root = view.element as unknown as Element;
    const detail = root.children[1]!;
    const row = root.children[0]!.children[0]!.children[0]!;
    expect(detail.scrollTop).toBe(0);
    changeTop = 400;
    row.click();
    await tick();
    expect(detail.scrollTop).toBe(300);
    changeTop = 290;
    row.click();
    await tick();
    expect(detail.scrollTop).toBe(490);
    unchanged = true;
    row.click();
    await tick();
    expect(detail.scrollTop).toBe(490);
    view.destroy();
    changeTop = 100;
});

test("history E keeps revision row elements when selecting and loading older pages", async () => {
    globals.document = { createElement: (tag: string) => new Element(tag) };
    const { HistoryView } = await import("../../../extensions/notes/browser/history-view.ts");
    const api = {
        history: async (_id: string, before?: number) => {
            const top = before === undefined ? 120 : before - 1;
            const revisions = Array.from({ length: 50 }, (_, i) => ({ rev: top - i, author: "person", kind: "save", createdAt: 0 }));
            return { revisions, next_before: top - 49 };
        },
        revision: async (_id: string, rev: number) => ({ text: `revision ${rev}` }),
    } as unknown as NotesApi;
    const view = new HistoryView(api, "n", async () => {});
    view.open();
    await tick();
    const root = view.element as unknown as Element;
    const sidebar = root.children[0]!;
    const list = sidebar.children[0]!;
    const picked = list.children[39]!;
    picked.click();
    await tick();
    expect(list.children[39]).toBe(picked);
    expect(picked.attributes.get("aria-current")).toBe("true");
    sidebar.children[1]!.children[0]!.click();
    await tick();
    expect(list.children[39]).toBe(picked);
    const older = list.children[75]!;
    older.click();
    await tick();
    expect(list.children[75]).toBe(older);
    expect(older.attributes.get("aria-current")).toBe("true");
    view.destroy();
});
