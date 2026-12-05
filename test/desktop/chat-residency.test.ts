import { expect, test } from "bun:test";

import { CHAT_IDLE_RELEASE_MS, CHAT_RESIDENT_LIMIT, ChatResidency, type ChatResidencyTab } from "../../clients/ui/src/chat/residency.ts";

const tab = (id: string, visible: boolean, preferMain = false): ChatResidencyTab => ({ id, visible, preferMain });

test("@core a hidden chat keeps its slot for ten minutes and a visible chat never expires", () => {
    const residency = new ChatResidency();
    const initial = residency.update([tab("center", true, true), tab("right", true)], 0);
    expect(initial.panes.get("center")).toBe("main");
    expect(initial.panes.get("right")).toBe("chat:0");
    const hidden = residency.update([tab("center", true, true), tab("right", false)], 25);
    expect(hidden.nextExpiry).toBe(25 + CHAT_IDLE_RELEASE_MS);
    expect(residency.update([tab("center", true, true), tab("right", false)], CHAT_IDLE_RELEASE_MS + 24).panes.size).toBe(2);
    const expired = residency.update([tab("center", true, true), tab("right", false)], CHAT_IDLE_RELEASE_MS + 25);
    expect(expired.released).toEqual([{ id: "right", pane: "chat:0", reason: "idle" }]);
    expect([...expired.panes.keys()]).toEqual(["center"]);
    expect(expired.nextExpiry).toBeUndefined();
});

test("@core revisiting resets the hidden deadline without changing its slot", () => {
    const residency = new ChatResidency(100);
    residency.update([tab("a", true)], 0);
    residency.update([tab("a", false)], 10);
    const returned = residency.update([tab("a", true)], 110);
    expect(returned.panes.get("a")).toBe("chat:0");
    expect(returned.released).toEqual([]);
    expect(residency.update([tab("a", false)], 120).nextExpiry).toBe(220);
});

test("@core pressure reclaims the oldest hidden slot before a visible chat", () => {
    const residency = new ChatResidency(100, ["main", "chat:0", "chat:1"]);
    residency.update([tab("a", true, true), tab("b", true), tab("c", true)], 0);
    residency.update([tab("a", false, true), tab("b", true), tab("c", true)], 10);
    residency.update([tab("a", false, true), tab("b", false), tab("c", true)], 20);
    const next = residency.update([tab("a", false), tab("b", false), tab("c", true), tab("d", true)], 30);
    expect(next.released).toEqual([{ id: "a", pane: "main", reason: "pressure" }]);
    expect(next.panes.get("c")).toBe("chat:1");
    expect(next.panes.get("d")).toBe("main");
    expect(next.unavailable).toEqual([]);
});

test("@core never-visited chats use no slots and a close releases only its own lease", () => {
    const residency = new ChatResidency(100, ["chat:0", "chat:1"]);
    const many = Array.from({ length: 50 }, (_, index) => tab(`tab.${index}`, index < 2));
    const opened = residency.update(many, 0);
    expect(opened.panes.size).toBe(2);
    const closed = residency.update(many.filter((item) => item.id !== "tab.0"), 1);
    expect(closed.released).toEqual([{ id: "tab.0", pane: "chat:0", reason: "closed" }]);
    expect(closed.panes.get("tab.1")).toBe("chat:1");
    const revisit = residency.update(many.filter((item) => item.id !== "tab.0").map((item) => tab(item.id, item.id === "tab.1" || item.id === "tab.49")), 2);
    expect(revisit.panes.get("tab.49")).toBe("chat:0");
});

test("@core default residency never loads more than six conversations", () => {
    const residency = new ChatResidency();
    const tabs = Array.from({ length: 20 }, (_, index) => tab(`tab.${index}`, false));
    for (let index = 0; index < tabs.length; index += 1) {
        const showing = tabs.map((item, at) => tab(item.id, at === index, at === index));
        const state = residency.update(showing, index);
        expect(state.panes.size).toBeLessThanOrEqual(CHAT_RESIDENT_LIMIT);
        expect(state.panes.has(`tab.${index}`)).toBe(true);
    }
});

test("a shortage of slots reports every visible chat that could not be served", () => {
    const residency = new ChatResidency(100, ["chat:0"]);
    const result = residency.update([tab("a", true), tab("b", true)], 0);
    expect(result.panes.get("a")).toBe("chat:0");
    expect(result.unavailable).toEqual(["b"]);
    expect(result.released).toEqual([]);
});
