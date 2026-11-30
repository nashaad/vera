import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importLegacyFilters } from "../src/import-filters.ts";
import { ImportSource } from "../src/import-source.ts";
import { migrate } from "../src/schema.ts";
import type { Context } from "../src/internal.ts";
import type { ImportCount } from "../src/types.ts";

interface Fixture {
    source: Database;
    context: Context;
    count: ImportCount;
    add(id: number, path: string): void;
    run(): void;
}

const cleanups: Array<() => void> = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

function fixture(): Fixture {
    const dir = mkdtempSync(join(tmpdir(), "arc-filter-"));
    const source = new Database(join(dir, "source.sqlite"));
    const db = new Database(join(dir, "destination.sqlite"));
    cleanups.push(() => { source.close(); db.close(); rmSync(dir, { recursive: true, force: true }); });
    source.exec("CREATE TABLE saved_filters (id INTEGER PRIMARY KEY, name TEXT, path TEXT, created_at TEXT); CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT)");
    migrate(db, "account", "place");
    const context = { db, account: "account", place: "place" };
    const count: ImportCount = { imported: 0, skipped: 0, skippedByReason: {} };
    return {
        source, context, count,
        add(id, path) {
            source.query("INSERT INTO saved_filters VALUES (?, ?, ?, ?)").run(id, `Filter ${id}`, path, "2024-01-02 03:04:05");
        },
        run() { db.transaction(() => importLegacyFilters(context, new ImportSource(source), count))(); },
    };
}

function rows(f: Fixture): Array<{ name: string; filter_json: string; view_json: string; legacy: string; created_at: string; updated_at: string }> {
    return f.context.db.query<{ name: string; filter_json: string; view_json: string; legacy: string; created_at: string; updated_at: string }, []>(
        "SELECT name, filter_json, view_json, legacy, created_at, updated_at FROM saved_filters ORDER BY id",
    ).all();
}

test("@core legacy saved filters map supported criteria and preserve metadata", () => {
    const f = fixture();
    f.source.exec("INSERT INTO projects VALUES ('old', 'Crow')");
    f.context.db.query("INSERT INTO projects (place, name, status, created_at, updated_at) VALUES ('place', 'Crow', 'planned', '2024', '2024')").run();
    f.add(1, "/ui/issues?type=work&project=old&status=ready&priority=2&sort=newest");
    f.add(2, "/ui?priority=3");
    f.add(3, "/ui/issues?type=todo&open=true");
    f.add(4, "/ui/issues?type=work&project=none&archived=false");
    f.add(5, "/ui?showDone=false");
    f.add(6, "/ui?open=true");
    f.add(7, "/ui/issues?type=work&sort=priority");
    f.add(8, "/ui?showDone=true");
    f.add(9, "/ui/issues?sort=");
    f.add(10, "/ui/issues?kind=decided&sort=updated");
    f.run();
    const result = rows(f);
    expect(f.count).toEqual({ imported: 10, skipped: 0, skippedByReason: {} });
    expect(JSON.parse(result[0]!.filter_json)).toEqual({ kind: "task", project: f.context.db.query<{ number: number }, []>("SELECT number FROM projects WHERE name = 'Crow'").get()!.number, status: "ready", maxPriority: 2 });
    expect(JSON.parse(result[0]!.view_json)).toEqual({
        layout: "list", groupBy: "status", order: "newest",
        properties: ["id", "priority", "project", "topic", "assignee", "sessions", "place", "age"],
    });
    expect(JSON.parse(result[0]!.legacy)).toEqual({ id: 1, path: "/ui/issues?type=work&project=old&status=ready&priority=2&sort=newest" });
    expect(result[0]!.created_at).toBe("2024-01-02T03:04:05.000Z");
    expect(result[0]!.updated_at).toBe(result[0]!.created_at);
    expect(JSON.parse(result[1]!.filter_json)).toEqual({ kind: "todo", status: "ready", maxPriority: 3 });
    expect(JSON.parse(result[1]!.view_json)).toEqual({ layout: "list", groupBy: "status", order: "priority", properties: ["place"] });
    expect(JSON.parse(result[2]!.filter_json)).toEqual({ kind: "todo", status: "ready" });
    expect(JSON.parse(result[3]!.filter_json)).toEqual({ kind: "task", project: f.context.db.query<{ number: number }, []>("SELECT number FROM projects WHERE name = 'Personal'").get()!.number });
    expect(JSON.parse(result[4]!.filter_json)).toEqual({ kind: "todo", status: "ready" });
    expect(JSON.parse(result[5]!.filter_json)).toEqual({ kind: "todo", status: "ready" });
    expect(JSON.parse(result[6]!.filter_json)).toEqual({ kind: "task" });
    expect(JSON.parse(result[6]!.view_json).order).toBe("priority");
    expect(JSON.parse(result[7]!.filter_json)).toEqual({ kind: "todo" });
    expect(JSON.parse(result[8]!.view_json).order).toBe("priority");
    expect(JSON.parse(result[9]!.filter_json)).toEqual({ commentKind: "decided" });
    expect(JSON.parse(result[9]!.view_json).order).toBe("updated");
});

test("@core legacy saved filters skip unsupported or invalid criteria", () => {
    const f = fixture();
    const paths = [
        "/ui/issues?q=crow", "/ui/issues?topic=Crow", "/ui/issues?assigned_to=none",
        "/ui/issues?assigned_to=node", "/ui?project=old", "/ui/issues?project=old",
        "/ui?due=today", "/ui?notes=true", "/ui/issues?has_media=true",
        "/ui/issues?stale=true", "/ui/issues?mine=true", "/ui/issues?other=x",
        "/ui/issues?priority=9", "/ui/issues?status=ready&status=done", "/ui/issues?archived=true",
        "/ui/issues?open=true", "/ui/issues?type=todo&open=true&status=done", "/wrong",
        "/ui/issues?includeArchived=true", "/ui?includeArchived=true", "/ui/issues?kind=unknown",
    ];
    paths.forEach((path, i) => f.add(i + 1, path));
    f.run();
    expect(f.count.imported).toBe(0);
    expect(f.count.skipped).toBe(paths.length);
    expect(f.count.skippedByReason).toEqual({
        "unsupported:q": 1, "unsupported:topic": 1, "unsupported:assigned_to": 2,
        "unsupported:project": 2, "unsupported:due": 1, "unsupported:notes": 1,
        "unsupported:has_media": 1, "unsupported:stale": 1, "unsupported:mine": 1,
        "unsupported:other": 1, "unsupported:priority": 1, "duplicate:status": 1,
        "unsupported:archived": 1, "unsupported:open": 2, "invalid:path": 1,
        "unsupported:includeArchived": 2, "unsupported:kind": 1,
    });
    expect(rows(f)).toHaveLength(0);
});

test("@core legacy saved filters preserve existing edits on repeat", () => {
    const f = fixture();
    f.add(7, "/ui/issues?type=work");
    f.run();
    f.context.db.exec("UPDATE saved_filters SET name = 'Edited', filter_json = '{}'");
    f.source.exec("UPDATE saved_filters SET path = '/ui?due=today' WHERE id = 7");
    f.run();
    expect(rows(f)[0]!.name).toBe("Edited");
    expect(rows(f)[0]!.filter_json).toBe("{}");
    expect(f.count).toEqual({ imported: 1, skipped: 1, skippedByReason: { already_imported: 1 } });
});
