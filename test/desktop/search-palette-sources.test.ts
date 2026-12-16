import { expect, test } from "bun:test";

import {
    noteIdArgument,
    notesPinArgument,
    notesSearchArgument,
    parseArtifacts,
    parseNotes,
    parseSchedules,
    notesSearchBody,
} from "../../clients/desktop/src/palette-requests.ts";
import { artifactItems, itemId, noteRows, projectItems, scheduleItems, targetOf } from "../../clients/ui/src/overlays/search-items.ts";
import { mixedRows, type LoadedSources } from "../../clients/ui/src/overlays/search-rows.ts";
import { searchOptionsOf } from "../../clients/ui/src/overlays/search-start.ts";
import { listenForPageShow, pageListening, requestPageShow } from "../../clients/ui/src/views/page-show.ts";
import type { ArcProjectSummary } from "../../packages/arc/src/types.ts";

test("@core the notes search argument keeps known methods and sorts and refuses the rest", () => {
    const base = { query: "plan", offset: 0, method: "keyword", sort: "relevance" } as const;
    expect(notesSearchArgument(base)).toEqual(base);
    expect(notesSearchArgument({ ...base, tag: "vera" })).toEqual({ ...base, tag: "vera" } as typeof base & { tag: string });
    expect(notesSearchArgument({ ...base, method: "fuzzy" })).toBeUndefined();
    expect(notesSearchArgument({ ...base, sort: "" })).toBeUndefined();
    expect(notesSearchArgument({ ...base, sort: "toString" })).toBeUndefined();
    expect(notesSearchArgument({ ...base, offset: -1 })).toBeUndefined();
    expect(notesSearchArgument({ ...base, offset: 1.5 })).toBeUndefined();
    expect(notesSearchArgument({ ...base, tag: "" })).toBeUndefined();
    expect(notesSearchArgument({ ...base, query: "x".repeat(1001) })).toBeUndefined();
    expect(notesSearchArgument("plan")).toBeUndefined();
});

test("@core a pin needs a name, and Best match pins with no sort", () => {
    expect(notesPinArgument({ title: "  Plans ", query: "plan", method: "semantic", sort: "" }))
        .toEqual({ title: "Plans", query: "plan", method: "semantic", sort: "" });
    expect(notesPinArgument({ title: "  ", query: "plan", method: "keyword", sort: "" })).toBeUndefined();
    expect(notesPinArgument({ title: "P", query: "plan", method: "keyword", sort: "bogus" })).toBeUndefined();
    expect(noteIdArgument("n1")).toBe("n1");
    expect(noteIdArgument("")).toBeUndefined();
    expect(noteIdArgument("x".repeat(129))).toBeUndefined();
});

test("@core replies from Notes, Artifacts and the scheduler are read or refused whole", () => {
    expect(parseNotes([{ id: "n1", title: "Plan", updatedAt: 5, snippet: "a ⟦plan⟧", path: "Work" }]))
        .toEqual([{ id: "n1", title: "Plan", snippet: "a ⟦plan⟧", path: "Work", updatedAt: 5 }]);
    expect(parseNotes([{ id: "n1", title: "Plan" }])).toBeUndefined();
    expect(parseNotes(Array.from({ length: 51 }, (_, at) => ({ id: `n${at}`, title: "", updatedAt: 0 })))).toBeUndefined();
    expect(parseArtifacts([{ sessionId: "s1", name: "plan", title: "Plan", updatedAt: 3, openComments: 2 }]))
        .toEqual([{ sessionId: "s1", name: "plan", title: "Plan", updatedAt: 3, openComments: 2 }]);
    const iso = "2026-12-08T10:00:00.000Z";
    expect(parseArtifacts([{ sessionId: "s1", name: "plan", title: "Plan", updatedAt: iso, openComments: 0 }]))
        .toEqual([{ sessionId: "s1", name: "plan", title: "Plan", updatedAt: Date.parse(iso), openComments: 0 }]);
    expect(parseArtifacts([{ sessionId: "s1", name: "plan", title: "Plan", updatedAt: "not a date" }])?.[0]?.updatedAt).toBe(0);
    expect(parseArtifacts([{ sessionId: "s1", name: "x".repeat(65), title: "Plan" }])).toBeUndefined();
    expect(parseSchedules([{ schedule_id: "daily", cron: "0 9 * * *", timezone: "UTC", address: "s1", next_run_at: "2026-12-04T09:00:00Z", enabled: false }]))
        .toEqual([{ id: "daily", cron: "0 9 * * *", timezone: "UTC", address: "s1", nextRunAt: "2026-12-04T09:00:00Z", enabled: false }]);
    expect(parseSchedules([{ schedule_id: "daily", cron: "0 9 * * *", address: "s1" }])).toBeUndefined();
    expect(parseSchedules({})).toBeUndefined();
});

test("@core row ids carry their kind and read back to what they open", () => {
    for (const target of [
        { kind: "note", id: "n:1" },
        { kind: "artifact", sessionId: "s-1", name: "plan" },
        { kind: "task", id: "t1" },
        { kind: "project", key: 7 },
        { kind: "schedule", address: "s-1" },
    ] as const) {
        expect(targetOf(itemId(target))).toEqual(target);
    }
    expect(targetOf("agent-123")).toBeUndefined();
    expect(targetOf("project:x")).toBeUndefined();
});

test("@core rows show the session behind an artifact or schedule, and a paused schedule says so", () => {
    const names = new Map([["s1", "Planning"]]);
    const [artifact] = artifactItems([{ sessionId: "s1", name: "plan", title: "Plan", updatedAt: 0, openComments: 1 }], names, 0);
    expect(artifact).toMatchObject({ label: "Plan", detail: "Planning", snippet: "1 open comment" });
    const [paused, unknown] = scheduleItems([
        { id: "daily", cron: "0 9 * * *", timezone: "UTC", address: "s1", nextRunAt: "", enabled: false },
        { id: "weekly", cron: "0 9 * * 1", timezone: "", address: "s9", nextRunAt: "", enabled: true },
    ], names);
    expect(paused).toMatchObject({ label: "daily", detail: "Planning", age: "Paused", snippet: "0 9 * * * · UTC · paused" });
    expect(unknown).toMatchObject({ detail: "s9", age: "", snippet: "0 9 * * 1" });
    const [note] = noteRows([{ id: "n1", title: "", snippet: "the ⟦plan⟧ here", path: "", updatedAt: 0 }], 0);
    expect(note?.item).toMatchObject({ label: "Untitled note", snippet: "the plan here" });
});

test("@core the All tab takes a few of each shown source, in tab order", () => {
    const project = (key: number): ArcProjectSummary => ({
        key, place: "p", name: `Plan ${key}`, brief: "", status: "in_progress", targetDate: null, createdAt: "", updatedAt: "", archivedAt: null,
    });
    const sources: LoadedSources = {
        notes: [{ id: "n1", title: "Plan", snippet: "", path: "", updatedAt: 0 }],
        artifacts: [{ sessionId: "s1", name: "plan", title: "Plan", updatedAt: 0, openComments: 0 }],
        schedules: [],
        tasks: [],
        projects: Array.from({ length: 8 }, (_, at) => project(at)),
        sessionNames: new Map(),
    };
    const rows = mixedRows(sources, "plan", 0, new Set(["notes", "projects"]));
    expect(rows.map((entry) => entry.item.id)).toEqual(["note:n1", "project:0", "project:1", "project:2", "project:3", "project:4"]);
    expect(projectItems([project(1)], 0)[0]?.group).toBe("Arc projects");
});

test("@core options from a page are kept only as a small record of short strings", () => {
    expect(searchOptionsOf(undefined)).toEqual({});
    expect(searchOptionsOf({ method: "semantic", tag: "vera" })).toEqual({ method: "semantic", tag: "vera" });
    expect(searchOptionsOf({ method: 1 })).toBeUndefined();
    expect(searchOptionsOf(["semantic"])).toBeUndefined();
    expect(searchOptionsOf({ tag: "x".repeat(201) })).toBeUndefined();
    expect(searchOptionsOf(Object.fromEntries(Array.from({ length: 9 }, (_, at) => [`k${at}`, "v"])))).toBeUndefined();
});

test("@core a show request waits for its page to listen, and goes straight to one already listening", async () => {
    const path = "/x/test.pages/waits";
    const seen: Record<string, string>[] = [];
    const early = requestPageShow(`${path}?from=link`, { note: "n1" });
    expect(pageListening(path)).toBe(false);
    const stop = listenForPageShow(path, async (_id, query) => { seen.push({ ...query }); return true; });
    expect(await early).toBe(true);
    expect(pageListening(path)).toBe(true);
    expect(await requestPageShow(path, { note: "n2" })).toBe(true);
    expect(seen).toEqual([{ note: "n1" }, { note: "n2" }]);
    stop();
    expect(pageListening(path)).toBe(false);
    const other = listenForPageShow("/x/test.pages/other", async () => true);
    const refused = listenForPageShow(path, async () => false);
    expect(await requestPageShow(path, { note: "n3" })).toBe(false);
    other();
    refused();
});

test("a tag search sends the tag as a top level include filter", () => {
    const base = { query: "", offset: 0, method: "keyword", sort: "relevance" } as const;
    expect(notesSearchBody({ ...base, tag: "vera" })).toMatchObject({ include: ["vera"] });
    expect(notesSearchBody({ ...base, tag: "vera" })).not.toHaveProperty("filters");
    expect(notesSearchBody(base)).not.toHaveProperty("include");
});
