import { afterEach, expect, setSystemTime, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ArcStoreError, openArcStore, runIdempotentArcOperation } from "../src/index.ts";
import type { ArcOperationPorts, ArcStore } from "../src/index.ts";

const dirs: string[] = [];
const stores: ArcStore[] = [];
const identity = { account: "nash", place: "mbp" };
const subject = "captain";
const day = 24 * 60 * 60 * 1000;

function uuid(time = Date.now(), suffix = 1): string {
    const stamp = time.toString(16).padStart(12, "0");
    const tail = suffix.toString(16).padStart(12, "0");
    return `${stamp.slice(0, 8)}-${stamp.slice(8)}-7000-8000-${tail}`;
}

function setup() {
    const dir = mkdtempSync(join(tmpdir(), "arc-idempotent-"));
    dirs.push(dir);
    const file = join(dir, "store.sqlite");
    return { file, ...open(file) };
}

function open(file: string) {
    const store = openArcStore({ path: file, ...identity });
    stores.push(store);
    const ports: ArcOperationPorts = { store: () => store, identity: () => identity };
    return { store, ports };
}

function close(store: ArcStore) {
    stores.splice(stores.indexOf(store), 1);
    store.close();
}

function create(ports: ArcOperationPorts, key: string, title = "Crow", who = subject) {
    return runIdempotentArcOperation(ports, "create_task", { input: { title } }, { key, subject: who });
}

function count(file: string, table: "tasks" | "idempotent_writes"): number {
    const db = new Database(file);
    try {
        return (db.query(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
    } finally {
        db.close();
    }
}

function fillBytes(file: string, target: number): void {
    const db = new Database(file);
    try {
        const hash = "a".repeat(64);
        const response = `"${"x".repeat(4 * 1024 * 1024 - 1028)}"`;
        const insert = db.query("INSERT INTO idempotent_writes (subject, key, request_hash, response_json, record_size, expires_at) VALUES (?, ?, ?, ?, ?, ?)");
        for (let i = 0; i < 8; i++) {
            const fillerKey = `filler-${i}`;
            const size = Buffer.byteLength(subject + fillerKey + hash + response) + 8;
            insert.run(subject, fillerKey, hash, response, size, Date.now() + day);
        }
        const current = (db.query("SELECT encoded_bytes FROM idempotency_meta WHERE id = 1").get() as { encoded_bytes: number }).encoded_bytes;
        const fillerKey = "last-filler";
        const overhead = Buffer.byteLength(subject + fillerKey + hash) + 8;
        const finalSize = target - current;
        expect(finalSize).toBeGreaterThan(overhead + 2);
        const finalResponse = `"${"x".repeat(finalSize - overhead - 2)}"`;
        insert.run(subject, fillerKey, hash, finalResponse, finalSize, Date.now() + day);
        expect(db.query("SELECT encoded_bytes FROM idempotency_meta WHERE id = 1").get()).toEqual({ encoded_bytes: target });
    } finally {
        db.close();
    }
}

afterEach(() => {
    setSystemTime();
    for (const store of stores.splice(0)) store.close();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("disk replay survives lost replies and reopening, with subject and canonical input isolation", () => {
    const { file, store, ports } = setup();
    const key = uuid();
    const params = { input: { title: "Crow", body: "Treasure" } };
    const first = runIdempotentArcOperation(ports, "create_task", params, { key: key.toUpperCase(), subject });
    if (!first || typeof first !== "object" || !("id" in first) || typeof first.id !== "string") throw new Error("Creation failed");
    store.updateTask(first.id, { title: "Changed later" });
    const replay = runIdempotentArcOperation(ports, "create_task", { input: { body: "Treasure", title: "Crow" } }, { key, subject });
    if (!replay || typeof replay !== "object" || !("id" in replay) || typeof replay.id !== "string") throw new Error("Replay failed");
    expect(first).toEqual(replay);
    expect(runIdempotentArcOperation(ports, "create_task", { input: { title: "Other", body: "Treasure" } }, { key, subject })).toMatchObject({ code: "conflict" });
    expect(runIdempotentArcOperation(ports, "create_todo", params, { key, subject })).toMatchObject({ code: "conflict" });
    expect(runIdempotentArcOperation(ports, "create_task", params, { key, subject: "mate" })).toHaveProperty("id");
    close(store);
    const reopened = open(file);
    expect(runIdempotentArcOperation(reopened.ports, "create_task", params, { key, subject })).toEqual(first);
    expect(count(file, "tasks")).toBe(2);
    expect(count(file, "idempotent_writes")).toBe(2);
});

test("create, update and archive replay and non-write operations are rejected", () => {
    const { ports } = setup();
    for (const name of ["status", "list_tasks", "get_task", "record_session", "unknown"]) {
        expect(runIdempotentArcOperation(ports, name, {}, { key: uuid(), subject })).toMatchObject({ code: "invalid_request" });
    }
    for (const kind of ["task", "todo", "project"] as const) {
        const input = kind === "project" ? { name: "Ship" } : { title: kind };
        const created = runIdempotentArcOperation(ports, `create_${kind}`, { input }, { key: uuid(Date.now(), kind === "task" ? 1 : kind === "todo" ? 2 : 3), subject });
        if (!created || typeof created !== "object" || (!("id" in created) && !("key" in created))) throw new Error("Creation failed");
        const ref = "key" in created ? created.key : created.id;
        const patch = kind === "project" ? { name: "Changed" } : { title: "Changed" };
        const updateKey = uuid(Date.now(), kind === "task" ? 4 : kind === "todo" ? 5 : 6);
        const updated = runIdempotentArcOperation(ports, `update_${kind}`, { ref, patch }, { key: updateKey, subject });
        expect(runIdempotentArcOperation(ports, `update_${kind}`, { ref, patch }, { key: updateKey, subject })).toEqual(updated);
        expect(updated).not.toHaveProperty("code");
        const archiveKey = uuid(Date.now(), kind === "task" ? 7 : kind === "todo" ? 8 : 9);
        const archived = runIdempotentArcOperation(ports, `archive_${kind}`, { ref }, { key: archiveKey, subject });
        expect(archived).toHaveProperty("archivedAt");
        expect(runIdempotentArcOperation(ports, `archive_${kind}`, { ref }, { key: archiveKey, subject })).toEqual(archived);
    }
});

test("concurrent duplicate attempts on separate connections commit once", async () => {
    const { file } = setup();
    const worker = fileURLToPath(new URL("./idempotency-worker.ts", import.meta.url));
    const key = uuid();
    const entered = file + ".entered";
    const attempting = file + ".attempting";
    const first = Bun.spawn([process.execPath, worker, file, key, "first", entered, attempting], { stdout: "pipe", stderr: "pipe" });
    const second = Bun.spawn([process.execPath, worker, file, key, "second", entered, attempting], { stdout: "pipe", stderr: "pipe" });
    const [exitA, exitB, outA, outB, errA, errB] = await Promise.all([
        first.exited, second.exited, new Response(first.stdout).text(), new Response(second.stdout).text(),
        new Response(first.stderr).text(), new Response(second.stderr).text(),
    ]);
    expect([exitA, exitB, errA, errB]).toEqual([0, 0, "", ""]);
    expect(JSON.parse(outA)).toHaveProperty("id");
    expect(JSON.parse(outB)).toEqual(JSON.parse(outA));
    expect(count(file, "tasks")).toBe(1);
    expect(count(file, "idempotent_writes")).toBe(1);
}, 20000);

test("domain failures after mutation roll back the mutation and cache the error", () => {
    const { file, store, ports } = setup();
    const original = store.createTask;
    for (const [index, code] of ["invalid_request", "not_found", "conflict", "too_large"].entries()) {
        let calls = 0;
        store.createTask = (...args) => {
            calls++;
            original(...args);
            throw new ArcStoreError(code as "invalid_request" | "not_found" | "conflict" | "too_large", "failure");
        };
        const key = uuid(Date.now(), index + 1);
        const first = create(ports, key);
        expect(first).toMatchObject({ code });
        expect(create(ports, key)).toEqual(first);
        expect(calls).toBe(1);
        expect(count(file, "tasks")).toBe(0);
    }
    expect(count(file, "idempotent_writes")).toBe(4);
    store.createTask = original;
});

test("transient errors roll back and retry without a recorded result", () => {
    const { file, store, ports } = setup();
    const original = store.createTask;
    let calls = 0;
    store.createTask = (...args) => {
        calls++;
        const result = original(...args);
        if (calls === 1) throw new Error("temporary failure");
        return result;
    };
    const key = uuid();
    expect(create(ports, key)).toMatchObject({ code: "unavailable" });
    expect(count(file, "tasks")).toBe(0);
    expect(count(file, "idempotent_writes")).toBe(0);
    expect(create(ports, key)).toHaveProperty("id");
    expect(count(file, "tasks")).toBe(1);
});

test("ledger insertion failure rolls back the operation and permits retry", () => {
    const { file, ports } = setup();
    const db = new Database(file);
    db.run("CREATE TRIGGER reject_idempotent BEFORE INSERT ON idempotent_writes BEGIN SELECT RAISE(ABORT, 'blocked'); END");
    const key = uuid();
    expect(create(ports, key)).toMatchObject({ code: "unavailable" });
    expect(count(file, "tasks")).toBe(0);
    expect(count(file, "idempotent_writes")).toBe(0);
    db.run("DROP TRIGGER reject_idempotent");
    db.close();
    expect(create(ports, key)).toHaveProperty("id");
    expect(count(file, "tasks")).toBe(1);
});

test("an error-record failure rolls back and leaves the key retryable", () => {
    const { file, store, ports } = setup();
    const original = store.createTask;
    store.createTask = (...args) => {
        original(...args);
        throw new ArcStoreError("conflict", "failure");
    };
    const db = new Database(file);
    db.run("CREATE TRIGGER reject_error BEFORE INSERT ON idempotent_writes BEGIN SELECT RAISE(ABORT, 'blocked'); END");
    const key = uuid();
    expect(create(ports, key)).toMatchObject({ code: "unavailable" });
    expect(count(file, "tasks")).toBe(0);
    expect(count(file, "idempotent_writes")).toBe(0);
    db.run("DROP TRIGGER reject_error");
    db.close();
    const recorded = create(ports, key);
    expect(recorded).toMatchObject({ code: "conflict" });
    store.createTask = original;
    expect(create(ports, key)).toEqual(recorded);
    expect(count(file, "tasks")).toBe(0);
    expect(count(file, "idempotent_writes")).toBe(1);
});

test("oversized encoded response rolls back the mutation", () => {
    const { file, store, ports } = setup();
    const original = store.createTask;
    store.createTask = (...args) => ({ ...original(...args), body: "x".repeat(4 * 1024 * 1024) });
    const key = uuid();
    expect(create(ports, key)).toMatchObject({ code: "too_large" });
    expect(count(file, "tasks")).toBe(0);
    expect(create(ports, key)).toMatchObject({ code: "too_large" });
});

test("an oversized domain error is recorded as a size error after rollback", () => {
    const { file, store, ports } = setup();
    const original = store.createTask;
    store.createTask = (...args) => {
        original(...args);
        throw new ArcStoreError("conflict", "x".repeat(4 * 1024 * 1024));
    };
    const key = uuid();
    const first = create(ports, key);
    expect(first).toMatchObject({ code: "too_large" });
    expect(count(file, "tasks")).toBe(0);
    store.createTask = original;
    expect(create(ports, key)).toEqual(first);
    expect(count(file, "idempotent_writes")).toBe(1);
});

test("encoded result limit includes JSON overhead and counts UTF-8 bytes", () => {
    const { file, store, ports } = setup();
    const original = store.createTask;
    const limit = 4 * 1024 * 1024 - 1026;
    let extra = 0;
    store.createTask = (...args) => {
        const result = { ...original(...args), body: "" };
        const overhead = Buffer.byteLength(JSON.stringify(result));
        return { ...result, body: "x".repeat(limit - overhead - 4) + "🦜" + "x".repeat(extra) };
    };
    expect(create(ports, uuid(Date.now(), 1))).toHaveProperty("id");
    extra = 1;
    expect(create(ports, uuid(Date.now(), 2))).toMatchObject({ code: "too_large" });
    expect(count(file, "tasks")).toBe(1);
});

test("UUID validation enforces version, variant, skew and expiry", () => {
    const now = Date.now();
    setSystemTime(now);
    const { ports } = setup();
    for (const key of ["", "not-a-uuid", uuid(now).replace("-7000-", "-4000-"), uuid(now).replace("-8000-", "-0000-"), uuid(now + 60001)]) {
        expect(create(ports, key)).toMatchObject({ code: "invalid_request" });
    }
    expect(create(ports, uuid(now + 60000))).toHaveProperty("id");
    expect(create(ports, uuid(now - day))).toMatchObject({ code: "conflict" });
    expect(create(ports, uuid(now - day + 1))).toHaveProperty("id");
});

test("expiry pruning and clock rollback cannot revive an expired key after reopening", () => {
    const now = Date.now();
    setSystemTime(now);
    const { file, store, ports } = setup();
    const key = uuid(now);
    expect(create(ports, key)).toHaveProperty("id");
    setSystemTime(now + day);
    expect(create(ports, key)).toMatchObject({ code: "conflict" });
    setSystemTime(now + day + 2 * 60 * 1000);
    expect(create(ports, uuid(now + day + 2 * 60 * 1000, 2), "New")).toHaveProperty("id");
    expect(count(file, "idempotent_writes")).toBe(1);
    close(store);
    setSystemTime(now + 1000);
    const reopened = open(file);
    expect(create(reopened.ports, key)).toMatchObject({ code: "conflict" });
    expect(count(file, "tasks")).toBe(2);
});

for (const quota of ["records", "bytes"] as const) {
    test(`${quota} quota rejects new writes but permits replay`, () => {
        const { file, ports } = setup();
        const key = uuid();
        const first = create(ports, key);
        expect(first).toHaveProperty("id");
        if (quota === "records") {
            const db = new Database(file);
            db.run(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 9999)
                INSERT INTO idempotent_writes(subject, key, request_hash, response_json, record_size, expires_at)
                SELECT subject, 'filler-' || i, request_hash, response_json,
                    record_size - length(key) + length('filler-' || i), expires_at FROM idempotent_writes, n WHERE key = ?`, [key]);
            db.close();
        } else {
            fillBytes(file, 32 * 1024 * 1024);
        }
        expect(create(ports, key)).toEqual(first);
        expect(create(ports, uuid(Date.now(), 2), "New")).toMatchObject({ code: "unavailable" });
        expect(count(file, "tasks")).toBe(1);
    });
}

test("real validation errors are recorded and keep their original outcome", () => {
    const { file, store, ports } = setup();
    const invalidKey = uuid(Date.now(), 1);
    const invalid = runIdempotentArcOperation(ports, "create_task", { input: { title: 42 } }, { key: invalidKey, subject });
    expect(invalid).toMatchObject({ code: "invalid_request" });
    expect(runIdempotentArcOperation(ports, "create_task", { input: { title: 42 } }, { key: invalidKey, subject })).toEqual(invalid);
    expect(create(ports, invalidKey, "Valid")).toMatchObject({ code: "conflict" });

    const missingKey = uuid(Date.now(), 2);
    const missing = runIdempotentArcOperation(ports, "update_task", { ref: "mbp-1", patch: { title: "Changed" } }, { key: missingKey, subject });
    expect(missing).toMatchObject({ code: "not_found" });
    const task = store.createTask({ title: "New" });
    expect(runIdempotentArcOperation(ports, "update_task", { ref: "mbp-1", patch: { title: "Changed" } }, { key: missingKey, subject })).toEqual(missing);
    expect(store.getTask(task.id)?.title).toBe("New");

    const project = store.createProject({ name: "Ship" });
    const conflictKey = uuid(Date.now(), 3);
    const conflict = runIdempotentArcOperation(ports, "create_project", { input: { name: "Ship" } }, { key: conflictKey, subject });
    expect(conflict).toMatchObject({ code: "conflict" });
    store.updateProject(project.key, { name: "Renamed" });
    expect(runIdempotentArcOperation(ports, "create_project", { input: { name: "Ship" } }, { key: conflictKey, subject })).toEqual(conflict);

    const largeKey = uuid(Date.now(), 4);
    const large = create(ports, largeKey, "x".repeat(501));
    expect(large).toMatchObject({ code: "too_large" });
    expect(create(ports, largeKey, "x".repeat(501))).toEqual(large);
    expect(count(file, "idempotent_writes")).toBe(4);
});

test("the store selected for the ledger is also the store used for the write", () => {
    const first = setup();
    const second = setup();
    let calls = 0;
    const ports: ArcOperationPorts = {
        store: () => ++calls === 1 ? first.store : second.store,
        identity: () => identity,
    };
    const key = uuid();
    const result = create(ports, key);
    expect(result).toHaveProperty("id");
    expect(calls).toBe(1);
    expect(count(first.file, "tasks")).toBe(1);
    expect(count(first.file, "idempotent_writes")).toBe(1);
    expect(count(second.file, "tasks")).toBe(0);
    expect(count(second.file, "idempotent_writes")).toBe(0);
});

test("a serialization failure rolls back the write and leaves the key retryable", () => {
    const { file, store, ports } = setup();
    const original = store.createTask;
    store.createTask = (...args) => ({ ...original(...args), toJSON: () => { throw new Error("serialization"); } });
    const key = uuid();
    expect(create(ports, key)).toMatchObject({ code: "unavailable" });
    expect(count(file, "tasks")).toBe(0);
    expect(count(file, "idempotent_writes")).toBe(0);
    store.createTask = original;
    expect(create(ports, key)).toHaveProperty("id");
    expect(count(file, "tasks")).toBe(1);
});

test("expired records are pruned in bounded batches", () => {
    const now = Date.now();
    setSystemTime(now);
    const { file, ports } = setup();
    const db = new Database(file);
    db.run(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 130)
        INSERT INTO idempotent_writes(subject, key, request_hash, response_json, record_size, expires_at)
        SELECT 'expired', 'key-' || i, ?, '{}', 100, ? FROM n`, ["a".repeat(64), now - 1]);
    db.close();
    expect(create(ports, uuid(now, 1))).toHaveProperty("id");
    expect(count(file, "idempotent_writes")).toBe(3);
    expect(create(ports, uuid(now, 2))).toHaveProperty("id");
    expect(count(file, "idempotent_writes")).toBe(2);
});

test("failed ledger insertion also rolls back pruning and the time watermark", () => {
    const now = Date.now();
    setSystemTime(now);
    const { file, ports } = setup();
    const oldKey = uuid(now);
    const original = create(ports, oldKey);
    expect(original).toHaveProperty("id");
    const db = new Database(file);
    db.run("CREATE TRIGGER reject_after_prune BEFORE INSERT ON idempotent_writes BEGIN SELECT RAISE(ABORT, 'blocked'); END");
    const later = now + day + 2 * 60 * 1000;
    setSystemTime(later);
    expect(create(ports, uuid(later, 2), "New")).toMatchObject({ code: "unavailable" });
    expect(count(file, "idempotent_writes")).toBe(1);
    expect(db.query("SELECT watermark FROM idempotency_meta WHERE id = 1").get()).toEqual({ watermark: now });
    db.run("DROP TRIGGER reject_after_prune");
    db.close();
    setSystemTime(now + 1000);
    expect(create(ports, oldKey)).toEqual(original);
    setSystemTime(later);
    expect(create(ports, uuid(later, 2), "New")).toHaveProperty("id");
    expect(count(file, "idempotent_writes")).toBe(1);
});

test("byte quota rolls back an executing write when its actual result will not fit", () => {
    const { file, store, ports } = setup();
    const key = uuid(Date.now(), 1);
    const first = create(ports, key);
    expect(first).toHaveProperty("id");
    fillBytes(file, 32 * 1024 * 1024 - 1);
    let calls = 0;
    const original = store.createTask;
    store.createTask = (...args) => {
        calls++;
        return original(...args);
    };
    expect(create(ports, key)).toEqual(first);
    expect(create(ports, uuid(Date.now(), 2), "Cannot fit")).toMatchObject({ code: "unavailable" });
    expect(calls).toBe(1);
    expect(count(file, "tasks")).toBe(1);
    expect(count(file, "idempotent_writes")).toBe(10);
});

test("oversized parameters record a size error and bind it to the original input", () => {
    const { file, ports } = setup();
    const key = uuid();
    const body = "x".repeat(2 * 1024 * 1024);
    const params = { input: { title: "Crow", body } };
    const first = runIdempotentArcOperation(ports, "create_task", params, { key, subject });
    expect(first).toMatchObject({ code: "too_large" });
    expect(runIdempotentArcOperation(ports, "create_task", params, { key, subject })).toEqual(first);
    expect(runIdempotentArcOperation(ports, "create_task", { input: { title: "Crow", body: body + "x" } }, { key, subject })).toMatchObject({ code: "conflict" });
    expect(count(file, "tasks")).toBe(0);
    expect(count(file, "idempotent_writes")).toBe(1);
});

test("canonical hashing preserves Unicode across streaming chunk boundaries", () => {
    const { file, ports } = setup();
    const body = "x".repeat(8191) + "🦜" + "\\ud800" + "é";
    const key = uuid();
    const first = runIdempotentArcOperation(ports, "create_task", { input: { title: "Crow", body } }, { key, subject });
    expect(first).toHaveProperty("id");
    expect(runIdempotentArcOperation(ports, "create_task", { input: { body, title: "Crow" } }, { key, subject })).toEqual(first);
    expect(count(file, "tasks")).toBe(1);
});
