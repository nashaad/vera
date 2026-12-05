import { describe, expect, test } from "bun:test";
import { buildRightPanePicker, RIGHT_PANE_PICKER_LIMIT } from "../../clients/tui/right-pane-picker-model.ts";

describe("right pane picker model", () => {
    test("groups selectable rows and maps their targets", () => {
        const model = buildRightPanePicker({
            sideChats: [{ id: "same", title: "Crow's question", description: "Where is the map?" }],
            subagents: [{ id: "same", title: "raven", description: "Completed" }],
            files: ["/ship/maps/chart.md", "/ship/maps/chart.md"],
        });
        expect(model.request.rows).toEqual([
            { id: "new-chat", label: "+ New BTW", description: "Read-only chat with this conversation as context" },
            { id: "side-chat:same", label: "Crow's question", description: "Where is the map?", heading: "Side chats" },
            { id: "subagent:same", label: "raven", description: "Completed", heading: "Subagents" },
            { id: "file:/ship/maps/chart.md", label: "chart.md", description: "/ship/maps", heading: "Files" },
        ]);
        expect(model.targets.get("new-chat")).toEqual({ kind: "new-chat" });
        expect(model.targets.get("side-chat:same")).toEqual({ kind: "side-chat", id: "same" });
        expect(model.targets.get("subagent:same")).toEqual({ kind: "subagent", id: "same" });
        expect(model.targets.get("file:/ship/maps/chart.md")).toEqual({ kind: "file", path: "/ship/maps/chart.md" });
    });

    test("always offers a new chat and bounds each category", () => {
        const sessions = Array.from({ length: RIGHT_PANE_PICKER_LIMIT + 10 }, (_, i) => ({ id: String(i), title: "" }));
        const model = buildRightPanePicker({ sideChats: sessions, subagents: sessions, files: sessions.map((item) => `/ship/${item.id}`) });
        expect(model.request.rows.length).toBe(1 + RIGHT_PANE_PICKER_LIMIT * 3);
        expect(model.request.rows[1]?.label).toBe("0");
        expect(model.targets.has(`file:/ship/${RIGHT_PANE_PICKER_LIMIT}`)).toBe(false);
        expect(buildRightPanePicker({ sideChats: [], subagents: [], files: [] }).request.rows).toHaveLength(1);
        expect(buildRightPanePicker({ sideChats: [], subagents: [], files: [], newChatAvailable: false }).request.rows).toHaveLength(0);
    });
});
