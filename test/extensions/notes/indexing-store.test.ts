import { expect, jest, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotesStore } from "../../../extensions/notes/store.ts";
import { indexNotesBatch } from "../../../extensions/notes/store/indexing.ts";
import { countTitles, resolveTitle } from "../../../extensions/notes/store/refs.ts";

function drain(database: Database): void {
    while (indexNotesBatch(database)) {}
}

test("disk indexing resumes in batches, skips a failing note, and sees edits", () => {
    const dir = mkdtempSync(join(tmpdir(), "notes-index-"));
    const path = join(dir, "notes.db");
    const log = spyOn(console, "error").mockImplementation(() => {});
    let store = NotesStore.open(path);
    let database: Database | undefined;
    try {
        const target = store.create({ title: "Lantern", text: "light ^star", author: "person", now: 1 });
        const notes = Array.from({ length: 105 }, (_, index) => store.create({
            title: `Map ${index}`, text: "[[Lantern#^star]]", author: "person", now: index + 2,
        }));
        store.close();
        database = new Database(path);
        database.exec("PRAGMA foreign_keys = ON; DROP TABLE refs; DROP TABLE ref_targets; DROP TABLE note_titles; DROP TABLE note_index_state; PRAGMA user_version = 2");
        database.close();
        store = NotesStore.open(path);
        database = new Database(path);
        database.exec("PRAGMA foreign_keys = ON");
        expect(database.query<{ count: number }, []>("SELECT count(*) AS count FROM note_titles").get()!.count).toBe(0);
        expect(indexNotesBatch(database)).toBe(true);
        expect(database.query<{ cursor: number }, []>("SELECT cursor FROM note_index_state").get()!.cursor).toBe(50);
        database.close();
        store.close();
        store = NotesStore.open(path);
        database = new Database(path);
        database.exec("PRAGMA foreign_keys = ON");
        expect(database.query<{ cursor: number }, []>("SELECT cursor FROM note_index_state").get()!.cursor).toBe(50);
        store.save({ id: notes[75]!.id, baseRev: 1, text: "no link", author: "person" });
        store.rename(target.id, "Beacon");
        store.save({ id: notes[76]!.id, baseRev: 1, text: "[[Beacon#^star]]", author: "person" });
        database.query(`CREATE TRIGGER reject_one BEFORE INSERT ON ref_targets
            WHEN NEW.from_doc = '${notes[20]!.id}' BEGIN SELECT RAISE(ABORT, 'bad note'); END`).run();
        drain(database);
        expect(log.mock.calls.some((call) => String(call[0]).includes(notes[20]!.id))).toBe(true);
        expect(database.query<{ phase: string }, []>("SELECT phase FROM note_index_state").get()!.phase).toBe("incomplete");
        expect(database.query<{ count: number }, [string]>("SELECT count(*) AS count FROM refs WHERE from_doc = ?").get(notes[75]!.id)!.count).toBe(0);
        expect(database.query<{ to_doc: string }, [string]>("SELECT to_doc FROM refs WHERE from_doc = ?").get(notes[76]!.id)?.to_doc).toBe(target.id);
        expect(database.query<{ count: number }, [string]>("SELECT count(*) AS count FROM ref_targets WHERE from_doc = ?").get(notes[21]!.id)!.count).toBe(1);
    } finally {
        log.mockRestore();
        database?.close(false);
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});

test("live title resolution and reference reconciliation survive skipped titles and writes", () => {
    const dir = mkdtempSync(join(tmpdir(), "notes-index-"));
    const path = join(dir, "notes.db");
    const log = spyOn(console, "error").mockImplementation(() => {});
    let store = NotesStore.open(path);
    let database: Database | undefined;
    try {
        const first = store.create({ title: "Café", text: "first ^one", author: "person" });
        const second = store.create({ title: "CAFE\u0301", text: "second ^two", author: "person" });
        const source = store.create({ title: "Map", text: "empty", author: "person" });
        store.close();
        database = new Database(path);
        database.exec("DROP TABLE refs; DROP TABLE ref_targets; DROP TABLE note_titles; DROP TABLE note_index_state; PRAGMA user_version = 2");
        database.close();
        store = NotesStore.open(path);
        database = new Database(path);
        database.exec("PRAGMA foreign_keys = ON");
        expect(countTitles(database, "café")).toBe(2);
        expect(resolveTitle(database, "café", null)).toBeUndefined();
        expect(resolveTitle(database, "café", "two")?.id).toBe(second.id);
        store.save({ id: source.id, baseRev: 1, text: "[[Café#^two]]", author: "person" });
        database.query("DELETE FROM refs WHERE from_doc = ?").run(source.id);
        database.exec(`CREATE TRIGGER reject_title BEFORE INSERT ON note_titles WHEN NEW.doc = '${second.id}' BEGIN SELECT RAISE(ABORT, 'bad title'); END`);
        drain(database);
        expect(database.query<{ phase: string }, []>("SELECT phase FROM note_index_state").get()?.phase).toBe("incomplete");
        expect(resolveTitle(database, "café", "two")?.id).toBe(second.id);
        expect(database.query<{ to_doc: string }, [string]>("SELECT to_doc FROM refs WHERE from_doc = ?").get(source.id)?.to_doc).toBe(second.id);
        database.exec("DROP TRIGGER reject_title");
        store.rename(second.id, "Beacon");
        expect(countTitles(database, "café")).toBe(1);
        expect(resolveTitle(database, "café", null)?.id).toBe(first.id);
    } finally {
        log.mockRestore();
        database?.close(false);
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});

test("opening a store schedules backlog indexing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "notes-index-"));
    const path = join(dir, "notes.db");
    let store = NotesStore.open(path);
    let database: Database | undefined;
    try {
        const target = store.create({ title: "Lantern", text: "light", author: "person" });
        const source = store.create({ title: "Map", text: "[[Lantern]]", author: "person" });
        store.close();
        database = new Database(path);
        database.exec("DROP TABLE refs; DROP TABLE ref_targets; DROP TABLE note_titles; DROP TABLE note_index_state; PRAGMA user_version = 2");
        database.close();
        store = NotesStore.open(path);
        database = new Database(path);
        for (let attempt = 0; attempt < 100; attempt++) {
            if (database.query<{ phase: string }, []>("SELECT phase FROM note_index_state LIMIT 1").get()?.phase === "done") break;
            await new Promise((resolve) => setTimeout(resolve, 5));
        }
        expect(database.query<{ phase: string }, []>("SELECT phase FROM note_index_state LIMIT 1").get()?.phase).toBe("done");
        expect(database.query<{ to_doc: string }, [string]>("SELECT to_doc FROM refs WHERE from_doc = ?").get(source.id)?.to_doc).toBe(target.id);
    } finally {
        database?.close(false);
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});

test("skipped notes retry after reopening without spinning on a persistent failure", async () => {
    const dir = mkdtempSync(join(tmpdir(), "notes-index-"));
    const path = join(dir, "notes.db");
    const log = spyOn(console, "error").mockImplementation(() => {});
    let store = NotesStore.open(path);
    let database: Database | undefined;
    try {
        const target = store.create({ title: "Lantern", text: "light", author: "person" });
        const source = store.create({ title: "Map", text: "[[Lantern]]", author: "person" });
        store.close();
        database = new Database(path);
        database.exec("DROP TABLE refs; DROP TABLE ref_targets; DROP TABLE note_titles; DROP TABLE note_index_state; PRAGMA user_version = 2");
        database.close();
        store = NotesStore.open(path);
        database = new Database(path);
        database.exec(`CREATE TRIGGER reject_title BEFORE INSERT ON note_titles WHEN NEW.doc = '${target.id}' BEGIN SELECT RAISE(ABORT, 'bad title'); END`);
        for (let attempt = 0; attempt < 100; attempt++) {
            if (database.query<{ phase: string }, []>("SELECT phase FROM note_index_state").get()?.phase === "incomplete") break;
            await new Promise((resolve) => setTimeout(resolve, 5));
        }
        expect(database.query<{ phase: string }, []>("SELECT phase FROM note_index_state").get()?.phase).toBe("incomplete");
        const failures = log.mock.calls.length;
        await new Promise((resolve) => setTimeout(resolve, 40));
        expect(log.mock.calls.length).toBe(failures);
        database.exec("DROP TRIGGER reject_title");
        store.close();
        store = NotesStore.open(path);
        for (let attempt = 0; attempt < 100; attempt++) {
            if (database.query<{ phase: string }, []>("SELECT phase FROM note_index_state").get()?.phase === "done") break;
            await new Promise((resolve) => setTimeout(resolve, 5));
        }
        expect(database.query<{ phase: string }, []>("SELECT phase FROM note_index_state").get()?.phase).toBe("done");
        expect(store.resolveLink("Lantern")).toMatchObject({ status: "resolved", note: { id: target.id } });
        expect(store.backlinks(target.id).backlinks.map((link) => link.id)).toEqual([source.id]);
    } finally {
        log.mockRestore();
        database?.close(false);
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});

test("a transient indexing lock is retried and the timer stops on close", async () => {
    const dir = mkdtempSync(join(tmpdir(), "notes-index-"));
    const path = join(dir, "notes.db");
    const log = spyOn(console, "error").mockImplementation(() => {});
    const store = NotesStore.open(path);
    const database = new Database(path);
    try {
        const target = store.create({ title: "Lantern", text: "light", author: "person" });
        database.exec("UPDATE note_index_state SET phase = 'titles', cursor = 0");
        (store as unknown as { database: Database }).database.exec("PRAGMA busy_timeout = 0");
        database.exec("BEGIN IMMEDIATE");
        for (let attempt = 0; attempt < 100 && log.mock.calls.length === 0; attempt++) {
            await new Promise((resolve) => setTimeout(resolve, 5));
        }
        expect(log.mock.calls.length).toBeGreaterThan(0);
        database.exec("COMMIT");
        for (let attempt = 0; attempt < 150; attempt++) {
            if (database.query<{ phase: string }, []>("SELECT phase FROM note_index_state").get()?.phase === "done") break;
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(database.query<{ phase: string }, []>("SELECT phase FROM note_index_state").get()?.phase).toBe("done");
        expect(store.resolveLink("Lantern")).toMatchObject({ status: "resolved", note: { id: target.id } });
    } finally {
        try { database.exec("ROLLBACK"); } catch {}
        store.close();
        database.close();
        log.mockRestore();
        rmSync(dir, { recursive: true, force: true });
    }
});

test("batch failures back off, throttle repeated errors, and reset after success", () => {
    const dir = mkdtempSync(join(tmpdir(), "notes-index-"));
    const path = join(dir, "notes.db");
    jest.useFakeTimers();
    const timer = spyOn(globalThis, "setTimeout");
    const log = spyOn(console, "error").mockImplementation(() => {});
    const store = NotesStore.open(path);
    const database = new Database(path);
    const delays = () => timer.mock.calls.map((call) => call[1]);
    let closed = false;
    try {
        database.exec(`UPDATE note_index_state SET phase = 'titles', cursor = 0;
            CREATE TRIGGER reject_index BEFORE UPDATE ON note_index_state
            BEGIN SELECT RAISE(ABORT, 'first failure'); END`);
        jest.advanceTimersByTime(0);
        expect(delays()).toEqual([0, 1000]);
        expect(log).toHaveBeenCalledTimes(1);

        jest.advanceTimersByTime(999);
        expect(delays()).toHaveLength(2);
        jest.advanceTimersByTime(1);
        expect(delays()).toEqual([0, 1000, 2000]);
        expect(log).toHaveBeenCalledTimes(1);

        database.exec(`DROP TRIGGER reject_index;
            CREATE TRIGGER reject_index BEFORE UPDATE ON note_index_state
            BEGIN SELECT RAISE(ABORT, 'second failure'); END`);
        jest.advanceTimersByTime(2000);
        expect(delays().at(-1)).toBe(4000);
        expect(log).toHaveBeenCalledTimes(2);
        expect(String(log.mock.calls[1]![1])).toContain("second failure");

        for (const [delay, nextDelay, logs] of [
            [4000, 8000, 2],
            [8000, 16000, 2],
            [16000, 32000, 2],
            [32000, 60000, 3],
            [60000, 60000, 4],
        ] as const) {
            const count = delays().length;
            jest.advanceTimersByTime(delay - 1);
            expect(delays()).toHaveLength(count);
            jest.advanceTimersByTime(1);
            expect(delays()).toHaveLength(count + 1);
            expect(delays().at(-1)).toBe(nextDelay);
            expect(log).toHaveBeenCalledTimes(logs);
        }

        database.exec(`DROP TRIGGER reject_index;
            CREATE TRIGGER reject_index BEFORE UPDATE ON note_index_state WHEN OLD.phase = 'refs'
            BEGIN SELECT RAISE(ABORT, 'refs failure'); END`);
        jest.advanceTimersByTime(60_000);
        jest.advanceTimersByTime(1);
        expect(database.query<{ phase: string }, []>("SELECT phase FROM note_index_state").get()?.phase).toBe("refs");
        expect(delays().slice(-2)).toEqual([0, 1000]);
        expect(String(log.mock.calls.at(-1)?.[1])).toContain("refs failure");

        const scheduled = delays().length;
        const logged = log.mock.calls.length;
        store.close();
        closed = true;
        jest.advanceTimersByTime(60_000);
        expect(delays()).toHaveLength(scheduled);
        expect(log).toHaveBeenCalledTimes(logged);
    } finally {
        if (!closed) store.close();
        database.close();
        timer.mockRestore();
        log.mockRestore();
        jest.useRealTimers();
        rmSync(dir, { recursive: true, force: true });
    }
});

test("unchanged references are not rewritten and unreferenced aliases are pruned", () => {
    const dir = mkdtempSync(join(tmpdir(), "notes-index-"));
    const path = join(dir, "notes.db");
    const store = NotesStore.open(path);
    const database = new Database(path);
    database.exec("PRAGMA foreign_keys = ON");
    try {
        const target = store.create({ title: "Lantern", text: "light ^new", author: "person" });
        const source = store.create({ title: "Map", text: "[[Lantern#^old]]", author: "person" });
        drain(database);
        database.query("INSERT INTO block_ids (doc, id, kind, target) VALUES (?, 'old', 'alias', 'new')").run(target.id);
        database.exec(`CREATE TRIGGER keep_target_delete BEFORE DELETE ON ref_targets BEGIN SELECT RAISE(ABORT, 'rewritten target'); END;
            CREATE TRIGGER keep_target_update BEFORE UPDATE ON ref_targets BEGIN SELECT RAISE(ABORT, 'rewritten target'); END;
            CREATE TRIGGER keep_ref_delete BEFORE DELETE ON refs BEGIN SELECT RAISE(ABORT, 'rewritten ref'); END;
            CREATE TRIGGER keep_ref_update BEFORE UPDATE ON refs BEGIN SELECT RAISE(ABORT, 'rewritten ref'); END`);
        store.save({ id: source.id, baseRev: 1, text: "[[Lantern#^old]]\nextra", author: "person" });
        expect(database.query("SELECT id FROM block_ids WHERE kind = 'alias'").all()).toEqual([{ id: "old" }]);
        database.exec("DROP TRIGGER keep_target_delete; DROP TRIGGER keep_target_update; DROP TRIGGER keep_ref_delete; DROP TRIGGER keep_ref_update");
        store.save({ id: source.id, baseRev: 2, text: "extra", author: "person" });
        expect(database.query("SELECT id FROM block_ids WHERE kind = 'alias'").all()).toEqual([]);
    } finally {
        database.close();
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});
