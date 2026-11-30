import { afterEach, expect, test } from "bun:test";
const historyPath = "../../../extensions/notes/browser/history-view.ts";
import type { NotesApi } from "../../../extensions/notes/browser/api.ts";

class Element {
    className = "";
    type = "";
    disabled = false;
    children: Element[] = [];
    parent: Element | undefined;
    scrollTop = 0;
    clientHeight = 300;
    attributes = new Map<string, string>();
    listeners = new Map<string, () => void>();
    private value = "";
    constructor(readonly tagName: string) {}
    set textContent(value: string) { this.value = value; this.children = []; }
    get textContent(): string { return this.value + this.children.map(child => child.textContent).join(""); }
    append(...children: Element[]): void { for (const child of children) child.parent = this; this.children.push(...children); }
    replaceChildren(...children: Element[]): void { this.value = ""; this.children = []; this.append(...children); }
    remove(): void { if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this); }
    removeAttribute(name: string): void { this.attributes.delete(name); }
    querySelector(selector: string): Element | null { return this.children.find(child => selector.split(", ").includes(child.tagName)) ?? null; }
    getBoundingClientRect(): { top: number; bottom: number } { return { top: 0, bottom: 300 }; }
    setAttribute(name: string, value: string): void { this.attributes.set(name, value); }
    addEventListener(name: string, callback: () => void): void { this.listeners.set(name, callback); }
    click(): void { if (!this.disabled) this.listeners.get("click")?.(); }
}

const globals = globalThis as unknown as { document: unknown };
const originalDocument = globals.document;
function setup(): void {
    globals.document = { createElement: (tag: string) => new Element(tag) };
}
afterEach(() => { globals.document = originalDocument; });
const tick = async (): Promise<void> => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
function element(value: unknown): Element { return value as Element; }
function descendants(root: Element): Element[] { return [root, ...root.children.flatMap(descendants)]; }
function button(root: Element, text: string): Element {
    const found = descendants(root).find(item => item.tagName === "button" && item.textContent.includes(text));
    if (!found) throw new Error(`Missing button ${text}`);
    return found;
}

test("history diff renders inserted, deleted and changed words", async () => {
    setup();
    const { renderDiff } = await import(historyPath);
    for (const [before, after, tag, text] of [
        ["one\n", "one\ntwo\n", "ins", "two"],
        ["one\ntwo\n", "one\n", "del", "two"],
        ["red crow\n", "blue crow\n", "del", "red"],
        ["red crow\n", "blue crow\n", "ins", "blue"],
    ]) {
        const root = new Element("pre");
        renderDiff(root, before!, after!);
        expect(root.children.some(child => child.tagName === tag && child.textContent.includes(text!))).toBe(true);
    }
});

test("history pages and restores the selected revision", async () => {
    setup();
    const { HistoryView } = await import(historyPath);
    const calls: (number | undefined)[] = [];
    const restored: number[] = [];
    const revision = (rev: number) => ({ doc: "n", rev, baseRev: rev - 1, author: "person", kind: "save" as const, createdAt: 0 });
    const api = {
        history: async (_id: string, before?: number) => {
            calls.push(before);
            return before === undefined ? { revisions: [revision(51)], next_before: 51 } : { revisions: [revision(50)], next_before: null };
        },
        revision: async (_id: string, rev: number) => ({ text: `revision ${rev}` }),
    } as unknown as NotesApi;
    const view = new HistoryView(api, "n", async (rev: number) => { restored.push(rev); });
    view.open();
    await tick();
    const root = element(view.element);
    button(root, "Load more").click();
    await tick();
    expect(calls).toEqual([undefined, 51]);
    button(root, "rev 50").click();
    await tick();
    expect(root.textContent).toContain("rev 49 to rev 50");
    button(root, "Restore as new revision").click();
    await tick();
    expect(restored).toEqual([50]);
    view.destroy();
});

test("history shows a restore refusal when conflicts opened elsewhere", async () => {
    setup();
    const { HistoryView } = await import(historyPath);
    const api = {
        history: async () => ({ revisions: [{ doc: "n", rev: 1, baseRev: 0, author: "person", kind: "save", createdAt: 0 }], next_before: null }),
        revision: async () => ({ text: "first" }),
    } as unknown as NotesApi;
    const view = new HistoryView(api, "n", async () => { throw new Error("Resolve open conflicts before restoring this note."); });
    view.open();
    await tick();
    const root = element(view.element);
    const restore = button(root, "Restore as new revision");
    restore.click();
    await tick();
    expect(root.textContent).toContain("Resolve open conflicts before restoring this note.");
    expect(restore.disabled).toBe(false);
    view.destroy();
});

test("history keeps a 200-row window and returns to the latest page", async () => {
    setup();
    const { HistoryView } = await import(historyPath);
    const pages: (number | undefined)[] = [];
    const reads: number[] = [];
    const api = {
        history: async (_id: string, before?: number) => {
            pages.push(before);
            const top = (before ?? 261) - 1;
            const revisions = Array.from({ length: Math.min(top, 50) }, (_, index) => {
                const rev = top - index;
                return { doc: "n", rev, baseRev: rev - 1, author: "person", kind: "save", createdAt: 0 };
            });
            const last = revisions.at(-1)?.rev;
            return { revisions, next_before: last !== undefined && last > 1 ? last : null };
        },
        revision: async (_id: string, rev: number) => { reads.push(rev); return { text: `revision ${rev}` }; },
    } as unknown as NotesApi;
    const view = new HistoryView(api, "n", async () => {});
    view.open();
    await tick();
    const root = element(view.element);
    const rows = () => descendants(root).filter(item => item.className === "notes-history-row");
    expect(rows()).toHaveLength(50);
    expect(reads).toEqual([260, 259]);
    expect(descendants(root).some(item => item.textContent === "Back to latest")).toBe(false);
    for (let page = 0; page < 3; page++) {
        button(root, "Load more").click();
        await tick();
    }
    expect(rows()).toHaveLength(200);
    expect(rows()[0]!.textContent).toContain("rev 260");
    expect(reads).toEqual([260, 259]);
    button(root, "Load more").click();
    await tick();
    expect(rows()).toHaveLength(200);
    expect(rows()[0]!.textContent).toContain("rev 210");
    expect(rows().at(-1)!.textContent).toContain("rev 11");
    expect(descendants(root).some(item => item.textContent === "Back to latest")).toBe(true);
    button(root, "rev 125").click();
    await tick();
    expect(reads).toEqual([260, 259, 125, 124]);
    expect(root.textContent).toContain("rev 124 to rev 125");
    button(root, "Load more").click();
    await tick();
    expect(rows()).toHaveLength(160);
    expect(rows()[0]!.textContent).toContain("rev 160");
    expect(rows().at(-1)!.textContent).toContain("rev 1");
    expect(descendants(root).some(item => item.textContent === "Load more")).toBe(false);
    button(root, "Back to latest").click();
    await tick();
    expect(rows()).toHaveLength(50);
    expect(rows()[0]!.textContent).toContain("rev 260");
    expect(rows().at(-1)!.textContent).toContain("rev 211");
    expect(pages).toEqual([undefined, 211, 161, 111, 61, 11, undefined]);
    expect(reads).toEqual([260, 259, 125, 124, 260, 259]);
    expect(descendants(root).some(item => item.textContent === "Back to latest")).toBe(false);
    view.destroy();
});

test("history ignores a stale revision after another selection or destroy", async () => {
    setup();
    const { HistoryView } = await import(historyPath);
    let resolveOld: ((value: { text: string }) => void) | undefined;
    const api = {
        history: async () => ({ revisions: [2, 1].map(rev => ({ doc: "n", rev, baseRev: 0, author: "person", kind: "save", createdAt: 0 })), next_before: null }),
        revision: async (_id: string, rev: number) => rev === 2 ? new Promise(resolve => { resolveOld = resolve; }) : { text: "first" },
    } as unknown as NotesApi;
    const view = new HistoryView(api, "n", async () => {});
    view.open();
    await tick();
    const root = element(view.element);
    button(root, "rev 1").click();
    await tick();
    resolveOld?.({ text: "stale" });
    await tick();
    expect(root.textContent).not.toContain("stale");
    expect(root.textContent).toContain("rev 1");
    view.destroy();
});
