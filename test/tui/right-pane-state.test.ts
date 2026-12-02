import { expect, test } from "bun:test";
import { MAX_RIGHT_PANE_TABS, TuiRightPaneState } from "../../clients/tui/right-pane-state.ts";

test("right pane keeps chats and files in one ordered set", () => {
    const pane = new TuiRightPaneState();
    const chat = pane.openChat("agent-1", "Chat");
    chat.scrollTop = 9;
    pane.openDocument("/workspace/a.md");
    pane.openChat("agent-2", "Pair");
    expect(pane.tabs.map((tab) => tab.title)).toEqual(["Chat", "a.md", "Pair"]);
    expect(pane.cycle(1)?.id).toBe(chat.id);
    expect(pane.selected?.scrollTop).toBe(9);
    pane.openDocument("/workspace/a.md");
    expect(pane.tabs).toHaveLength(3);
    expect(pane.selected?.kind).toBe("document");
    pane.remove(pane.selected!.id);
    expect(pane.selected?.id).toBe("chat:agent-2");
    pane.remove("chat:agent-1");
    expect(pane.selected?.id).toBe("chat:agent-2");
    pane.clear();
    expect(pane.tabs).toHaveLength(0);
    expect(pane.selected).toBeUndefined();
});

test("right pane refuses to evict tabs when full", () => {
    const pane = new TuiRightPaneState();
    for (let index = 0; index < MAX_RIGHT_PANE_TABS; index++) pane.openDocument(`/workspace/${index}.md`);
    expect(() => pane.openChat("extra", "Chat")).toThrow("limit");
    expect(pane.tabs).toHaveLength(MAX_RIGHT_PANE_TABS);
    pane.openDocument("/workspace/0.md");
    expect(pane.selected?.title).toBe("0.md");
});
