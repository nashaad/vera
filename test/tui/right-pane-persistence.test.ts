import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    loadTuiRightPaneLayout,
    persistedRightPaneTabId,
    restoreTuiRightPaneState,
    saveTuiRightPaneLayout,
    snapshotTuiRightPane,
    type TuiPersistedRightPaneLayout,
} from "../../clients/tui/right-pane-persistence.ts";
import { TuiRightPaneState } from "../../clients/tui/right-pane-state.ts";

function withHome(run: (home: string) => void): void {
    const home = mkdtempSync(join(tmpdir(), "vera-pane-test-"));
    try { run(home); } finally { rmSync(home, { recursive: true, force: true }); }
}

function diskPath(home: string, id: string): string {
    const hash = createHash("sha256").update(id).digest("hex");
    return join(home, "machine", "tui", "right-pane", `${hash}.json`);
}

const layout: TuiPersistedRightPaneLayout = {
    tabs: [
        { kind: "chat", agentId: "crow", owner: "captain", mention: "@crow", statusLabel: "sailing" },
        { kind: "document", path: "/deck/map.md" },
        { kind: "chat", agentId: "raven", owner: "captain" },
    ],
    selectedId: "document:/deck/map.md",
};

test("@core right pane store preserves mixed order, selection and empty tombstones", () => {
    withHome((home) => {
        expect(loadTuiRightPaneLayout("main", home)).toBeUndefined();
        saveTuiRightPaneLayout("main", layout, home);
        expect(loadTuiRightPaneLayout("main", home)).toEqual(layout);
        expect(persistedRightPaneTabId(layout.tabs[0]!)).toBe("chat:crow");
        expect(persistedRightPaneTabId(layout.tabs[1]!)).toBe("document:/deck/map.md");
        expect(statSync(diskPath(home, "main")).mode & 0o777).toBe(0o600);
        expect(readdirSync(join(home, "machine", "tui", "right-pane"))).toHaveLength(1);
        saveTuiRightPaneLayout("main", { tabs: [] }, home);
        expect(loadTuiRightPaneLayout("main", home)).toEqual({ tabs: [] });
    });
});

test("mixed tabs restore in order and preserve temporary chat identity", () => {
    withHome((home) => {
        const state = new TuiRightPaneState();
        state.openChat("durable", "Pair", { owner: "ext", attachmentLifetime: "durable", mention: "pair" });
        state.openDocument("/deck/map.md");
        state.openImage("/deck/map.png");
        state.openChat("temporary", "Btw", { owner: "ext", attachmentLifetime: "ephemeral" });
        const saved = snapshotTuiRightPane(state);
        expect(saved.tabs.map(persistedRightPaneTabId)).toEqual([
            "chat:durable", "document:/deck/map.md", "image:/deck/map.png", "chat:temporary",
        ]);
        expect(saved.selectedId).toBe("chat:temporary");
        saveTuiRightPaneLayout("main", saved, home);
        const restored = new TuiRightPaneState();
        restoreTuiRightPaneState(restored, loadTuiRightPaneLayout("main", home)!);
        expect(restored.tabs.map((tab) => tab.id)).toEqual(saved.tabs.map(persistedRightPaneTabId));
        expect(restored.selectedId).toBe(saved.selectedId);
        expect(restored.tabs[3]).toMatchObject({ kind: "chat", attachmentLifetime: "ephemeral" });
        expect(snapshotTuiRightPane(restored)).toEqual(saved);
    });
});

test("session hashes isolate layouts and prevent path traversal", () => {
    withHome((home) => {
        const id = "../../outside/session";
        saveTuiRightPaneLayout(id, layout, home);
        saveTuiRightPaneLayout("other", { tabs: [] }, home);
        expect(loadTuiRightPaneLayout(id, home)).toEqual(layout);
        expect(loadTuiRightPaneLayout("other", home)).toEqual({ tabs: [] });
        expect(readdirSync(home)).toEqual(["machine"]);
        expect(readdirSync(join(home, "machine", "tui", "right-pane"))).toHaveLength(2);
        expect(() => saveTuiRightPaneLayout("", layout, home)).toThrow();
    });
});

test("corrupt and oversized files fail without replacing stored data", () => {
    withHome((home) => {
        saveTuiRightPaneLayout("main", layout, home);
        const path = diskPath(home, "main");
        for (const text of ["{", JSON.stringify({ tabs: [], selectedId: "chat:missing" }), "x".repeat(256 * 1024 + 1)]) {
            writeFileSync(path, text);
            expect(() => loadTuiRightPaneLayout("main", home)).toThrow();
            expect(readFileSync(path, "utf8")).toBe(text);
        }
    });
});

test("rejects duplicate IDs, invalid selection and unsafe document paths", () => {
    withHome((home) => {
        saveTuiRightPaneLayout("main", layout, home);
        const bad: unknown[] = [
            { tabs: [layout.tabs[0], layout.tabs[0]] },
            { tabs: [layout.tabs[1], layout.tabs[1]] },
            { tabs: [], selectedId: "chat:missing" },
            { tabs: [{ kind: "chat", agentId: "crow", owner: "captain", attachmentLifetime: "unknown" }] },
            { tabs: [{ kind: "document", path: "../map.md" }] },
            { tabs: [{ kind: "document", path: "/deck/\0map.md" }] },
            { tabs: [{ kind: "document", path: "/deck/map.md", contents: "secret" }] },
        ];
        for (const value of bad) {
            expect(() => saveTuiRightPaneLayout("main", value as TuiPersistedRightPaneLayout, home)).toThrow();
            expect(loadTuiRightPaneLayout("main", home)).toEqual(layout);
            writeFileSync(diskPath(home, "main"), JSON.stringify(value));
            expect(() => loadTuiRightPaneLayout("main", home)).toThrow();
            saveTuiRightPaneLayout("main", layout, home);
        }
    });
});

test("enforces tab, string and serialized byte limits on writes and reads", () => {
    withHome((home) => {
        const tabs = Array.from({ length: 32 }, (_, index) => ({ kind: "chat" as const, agentId: `crow-${index}`, owner: "captain" }));
        saveTuiRightPaneLayout("main", { tabs }, home);
        expect(loadTuiRightPaneLayout("main", home)?.tabs).toHaveLength(32);
        const invalid: unknown[] = [
            { tabs: [...tabs, { kind: "chat", agentId: "extra", owner: "captain" }] },
            { tabs: [{ kind: "chat", agentId: "x".repeat(4097), owner: "captain" }] },
            { tabs: Array.from({ length: 32 }, (_, index) => ({ kind: "chat", agentId: `${index}`, owner: "x".repeat(4096), mention: "y".repeat(4096) })) },
        ];
        for (const value of invalid) {
            expect(() => saveTuiRightPaneLayout("main", value as TuiPersistedRightPaneLayout, home)).toThrow();
            expect(loadTuiRightPaneLayout("main", home)?.tabs).toHaveLength(32);
            writeFileSync(diskPath(home, "main"), JSON.stringify(value));
            expect(() => loadTuiRightPaneLayout("main", home)).toThrow();
            saveTuiRightPaneLayout("main", { tabs }, home);
        }
    });
});

test("@core a reopened terminal recovers its latest saved layout after home cleanup", () => {
    withHome((home) => {
        const hash = createHash("sha256").update("main").digest("hex") + ".json";
        for (const [folder, value] of [["tui-2", layout], ["tui", { tabs: [] }]] as const) {
            const dir = join(home, "machine", "leftover", folder, "right-pane");
            mkdirSync(dir, { recursive: true });
            writeFileSync(join(dir, hash), JSON.stringify(value));
        }
        expect(loadTuiRightPaneLayout("main", home)).toEqual(layout);
        saveTuiRightPaneLayout("main", { tabs: [] }, home);
        expect(loadTuiRightPaneLayout("main", home)).toEqual({ tabs: [] });
    });
});
