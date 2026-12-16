import { afterEach, beforeEach, expect, test } from "bun:test";
import { installDOM } from "../../dom.ts";
import { NoteTabs, type NoteTabsEvents } from "../../../extensions/notes/browser/note-tabs.ts";

let restore: () => void;

beforeEach(() => {
    restore = installDOM();
});

afterEach(() => restore());

function tabsWith(count: number, active: number): { tabs: NoteTabs; dropped: string[] } {
    const dropped: string[] = [];
    const events: NoteTabsEvents = {
        activate() {},
        close() {},
        add() {},
        changed() {},
        dropped: title => dropped.push(title),
    };
    const tabs = new NoteTabs(events);
    tabs.restore(Array.from({ length: count }, (_, at) => ({ id: `n${at}`, title: `t${at}` })), active);
    return { tabs, dropped };
}

test("a full strip drops the oldest tab that is not current and reports its title", () => {
    const { tabs, dropped } = tabsWith(20, 5);
    const index = tabs.insert({ id: "new", title: "fresh" });
    expect(tabs.tabs).toHaveLength(20);
    expect(dropped).toEqual(["t0"]);
    expect(tabs.tabs[index]!.title).toBe("fresh");
    expect(tabs.tabs[tabs.active]!.id).toBe("n5");
});

test("restoring more than 20 tabs keeps the first 20 with the active tab last", () => {
    const { tabs } = tabsWith(25, 22);
    expect(tabs.tabs).toHaveLength(20);
    expect(tabs.tabs.slice(0, 19).map(tab => tab.title)).toEqual(Array.from({ length: 19 }, (_, at) => `t${at}`));
    expect(tabs.tabs[19]!.id).toBe("n22");
    expect(tabs.active).toBe(19);
});

test("restoring more than 20 tabs with an early active tab keeps the first 20", () => {
    const { tabs } = tabsWith(25, 3);
    expect(tabs.tabs.map(tab => tab.id)).toEqual(Array.from({ length: 20 }, (_, at) => `n${at}`));
    expect(tabs.active).toBe(3);
});

test("the strip marks the edge that has more tabs past it", () => {
    const { tabs } = tabsWith(10, 0);
    const list = tabs.element.querySelector<HTMLElement>(".notes-tab-list")!;
    Object.defineProperty(list, "scrollWidth", { value: 1000, configurable: true });
    Object.defineProperty(list, "clientWidth", { value: 300, configurable: true });
    tabs.select(0);
    expect(tabs.element.classList.contains("overflow-end")).toBe(true);
    expect(tabs.element.classList.contains("overflow-start")).toBe(false);
    list.scrollLeft = 200;
    list.dispatchEvent(new Event("scroll"));
    expect(tabs.element.classList.contains("overflow-start")).toBe(true);
});
