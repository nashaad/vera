import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AssignmentService } from "../../clients/desktop/src/assignments.ts";
import { AssignmentStore } from "../../clients/desktop/src/model-assignments/assignment-store.ts";
import { runAssignmentTask } from "../../clients/desktop/src/model-assignments/run-task.ts";
import { changeArgument, parseAssignmentTask, parseAssignmentTaskReply } from "../../clients/desktop/src/model-assignments/task-protocol.ts";
import { slotOf, type AssignmentsView } from "../../clients/ui/src/protocol/assignments.ts";
import { MAX_DISABLED_INCLUDED, MAX_INCLUDED_ID_CHARS } from "../../clients/ui/src/protocol/included-extensions.ts";

const homes: string[] = [];
const startedIn = process.cwd();

function trialHome(config: Record<string, unknown> = {}): string {
    const home = mkdtempSync(join(tmpdir(), "vera-assignment-store-"));
    homes.push(home);
    writeFileSync(join(home, "config.json"), JSON.stringify({ schema_version: 1, model: "seed", ...config }));
    writeFileSync(join(home, "pool.json"), JSON.stringify({
        models: {
            "openrouter/big-1": { added: true, learned: { probe: { ok: true, seen: "2026-09-06" } } },
            "openrouter/small-1": { added: true },
        },
    }));
    return home;
}

function written(home: string): Record<string, unknown> {
    return (JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as { model_assignments?: Record<string, unknown> })
        .model_assignments ?? {};
}

function view(result: { readonly ok: boolean; readonly view?: AssignmentsView }): AssignmentsView {
    if (!result.ok || result.view === undefined) throw new Error(`expected a view, got ${JSON.stringify(result)}`);
    return result.view;
}

afterEach(() => {
    process.chdir(startedIn);
    for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

test("@core assignments are written to the home's config.json whatever folder the app started in", () => {
    const home = trialHome();
    const elsewhere = mkdtempSync(join(tmpdir(), "vera-assignment-cwd-"));
    homes.push(elsewhere);
    mkdirSync(join(elsewhere, ".vera"), { recursive: true });
    writeFileSync(join(elsewhere, "config.json"), "{ not json");
    process.chdir(elsewhere);

    const store = new AssignmentStore(home);
    const after = view(store.edit({ assignment: "compaction", provider: "openrouter", model: "big-1", reasoningEffort: "high" }));
    expect(written(home).compaction).toEqual({ models: [{ name: "big_1_openrouter", provider: "openrouter", model: "big-1", reasoning_effort: "high" }] });
    expect(slotOf(after, "compaction")).toMatchObject({ bound: true, source: "assignment", declared: [{ provider: "openrouter", model: "big-1", effort: "high" }] });
    // An unset job runs on the session's model.
    expect(slotOf(after, "reviewer")).toMatchObject({ bound: false, source: "session", running: [] });
    expect(slotOf(after, "reviewer")).not.toHaveProperty("inherits");
    expect(readFileSync(join(elsewhere, "config.json"), "utf8")).toBe("{ not json");
});

test("@core the classifier keeps its failsafe when its model changes, and loses both when unset", () => {
    const home = trialHome();
    const store = new AssignmentStore(home);
    view(store.edit({ assignment: "reviewer", provider: "openrouter", model: "big-1" }));
    view(store.edit({ assignment: "reviewer", provider: "openrouter", model: "small-1", failsafe: true }));
    const changed = view(store.edit({ assignment: "reviewer", provider: "openrouter", model: "big-1", reasoningEffort: "low" }));
    expect(slotOf(changed, "reviewer")?.declared.map((entry) => entry.model)).toEqual(["big-1", "small-1"]);
    const noFailsafe = view(store.edit({ assignment: "reviewer", failsafe: true }));
    expect(slotOf(noFailsafe, "reviewer")?.declared.map((entry) => entry.model)).toEqual(["big-1"]);
    const unset = view(store.edit({ assignment: "reviewer" }));
    expect(slotOf(unset, "reviewer")?.bound).toBe(false);
    expect(written(home).reviewer).toBeUndefined();
});

test("a failsafe needs a classifier first", () => {
    const store = new AssignmentStore(trialHome());
    const result = store.edit({ assignment: "reviewer", provider: "openrouter", model: "big-1", failsafe: true });
    expect(result).toEqual({ ok: false, reason: "Assign the classifier before choosing its failsafe." });
});

test("@core subagents add in order, move, drop and fall back to the spawning session's model", () => {
    const home = trialHome();
    const store = new AssignmentStore(home);
    view(store.edit({ assignment: "subagents", provider: "openrouter", model: "big-1" }));
    view(store.edit({ assignment: "subagents", provider: "openrouter", model: "small-1" }));
    const moved = view(store.edit({ assignment: "subagents", provider: "openrouter", model: "small-1", move: -1 }));
    expect(slotOf(moved, "subagents")?.declared.map((entry) => entry.model)).toEqual(["small-1", "big-1"]);
    const self = view(store.edit({ assignment: "subagents", allowSelf: true }));
    expect(slotOf(self, "subagents")?.allowSelf).toBe(true);
    view(store.edit({ assignment: "subagents", provider: "openrouter", model: "small-1", remove: true }));
    const last = view(store.edit({ assignment: "subagents", provider: "openrouter", model: "big-1", remove: true }));
    expect(slotOf(last, "subagents")).toMatchObject({ declared: [], allowSelf: true });
    expect(written(home).subagents).toEqual({ models: [], allow_self: true });
    view(store.edit({ assignment: "subagents", allowSelf: false }));
    expect(written(home).subagents).toEqual({ models: [], allow_self: false });
});

test("@core clearing subagent models preserves the switch in the saved configuration", () => {
    const home = trialHome();
    const store = new AssignmentStore(home);
    const initial = store.read();
    expect(initial.ok && slotOf(initial, "subagents")?.allowSelf).toBe(true);
    for (const allowSelf of [false, true]) {
        view(store.edit({ assignment: "subagents", allowSelf }));
        expect(written(home).subagents).toEqual({ models: [], allow_self: allowSelf });
        view(store.edit({ assignment: "subagents", provider: "openrouter", model: "big-1" }));
        const cleared = view(store.edit({ assignment: "subagents", clear: true }));
        expect(slotOf(cleared, "subagents")).toMatchObject({ declared: [], allowSelf });
        expect(written(home).subagents).toEqual({ models: [], allow_self: allowSelf });
        const reopened = new AssignmentStore(home).read();
        expect(reopened.ok && slotOf(reopened, "subagents")?.allowSelf).toBe(allowSelf);
    }
});

test("assigning one model to all keeps the subagent list and the failsafe", () => {
    const home = trialHome();
    const store = new AssignmentStore(home);
    view(store.edit({ assignment: "reviewer", provider: "openrouter", model: "big-1" }));
    view(store.edit({ assignment: "reviewer", provider: "openrouter", model: "big-1", failsafe: true }));
    view(store.edit({ assignment: "reviewer", provider: "openrouter", model: "small-1", failsafe: true }));
    view(store.edit({ assignment: "subagents", provider: "openrouter", model: "big-1" }));
    view(store.edit({ assignment: "subagents", allowSelf: false }));
    const result = store.assignAll("openrouter", "small-1");
    if (!result.ok) throw new Error(result.reason);
    expect(result.assigned).toHaveLength(3);
    expect(result.favorite).toBe(false);
    expect(slotOf(result.view, "subagents")?.declared.map((entry) => entry.model)).toEqual(["small-1", "big-1"]);
    expect(slotOf(result.view, "subagents")?.allowSelf).toBe(false);
    expect((written(home).subagents as { allow_self: boolean }).allow_self).toBe(false);
    expect(slotOf(result.view, "reviewer")?.declared.map((entry) => entry.model)).toEqual(["small-1"]);
    expect(slotOf(result.view, "compaction")?.declared.map((entry) => entry.model)).toEqual(["small-1"]);
});

test("a model outside the favorites is assigned and reported as needing to become one", () => {
    const store = new AssignmentStore(trialHome());
    const result = store.edit({ assignment: "compaction", provider: "openrouter", model: "new-1" });
    expect(result.ok && result.favorite).toBe(true);
});

test("with verification on, an unverified model is refused and nothing is written", () => {
    const home = trialHome({ verify_model_assignments: true });
    const store = new AssignmentStore(home);
    expect(store.edit({ assignment: "compaction", provider: "openrouter", model: "small-1" }))
        .toEqual({ ok: false, reason: "Verify this model before assigning it as a default." });
    expect(store.assignAll("openrouter", "small-1").ok).toBe(false);
    expect(written(home)).toEqual({});
});

test("a config.json that stops loading keeps the last view and refuses writes", () => {
    const home = trialHome();
    const store = new AssignmentStore(home);
    view(store.edit({ assignment: "compaction", provider: "openrouter", model: "big-1" }));
    writeFileSync(join(home, "config.json"), "{ not json");
    const read = store.read();
    if (!read.ok) throw new Error(read.reason);
    expect(read.notice).toContain("config.json could not be read");
    expect(slotOf(read, "compaction")?.bound).toBe(true);
    expect(store.edit({ assignment: "compaction", provider: "openrouter", model: "small-1" }).ok).toBe(false);
    expect(readFileSync(join(home, "config.json"), "utf8")).toBe("{ not json");
});

test("a change from the window is checked before it reaches the config", () => {
    expect(changeArgument({ assignment: "compaction", provider: "openrouter", model: "big-1", effort: "high" }))
        .toEqual({ assignment: "compaction", provider: "openrouter", model: "big-1", effort: "high" });
    expect(changeArgument({ assignment: "subagents", provider: "openrouter", model: "big-1", move: 1 }))
        .toEqual({ assignment: "subagents", provider: "openrouter", model: "big-1", move: 1 });
    expect(changeArgument({ assignment: "compaction" })).toEqual({ assignment: "compaction" });
    for (const bad of [
        null,
        "compaction",
        { assignment: "session" },
        { assignment: "compaction", model: "big-1" },
        { assignment: "compaction", provider: "Open Router", model: "big-1" },
        { assignment: "compaction", provider: "openrouter", model: "big-1", effort: "HIGH!" },
        { assignment: "compaction", allowSelf: true },
        { assignment: "compaction", provider: "openrouter", model: "big-1", failsafe: true },
        { assignment: "subagents", move: 1 },
        { assignment: "subagents", provider: "openrouter", model: "big-1", move: 2 },
        { assignment: "subagents", allowSelf: "yes" },
    ]) {
        expect(changeArgument(bad)).toBeUndefined();
    }
});

// Each task gets a fresh store and only what survives the copy between processes, as in the app.
function inTaskProcesses(home: string): AssignmentService {
    return new AssignmentService(home, async (task) => {
        const received = parseAssignmentTask(structuredClone(task));
        if (received === undefined) throw new Error("The task did not read.");
        const reply = parseAssignmentTaskReply(structuredClone(runAssignmentTask(received)));
        if (reply === undefined) throw new Error("The answer did not read.");
        return reply;
    });
}

test("@core across task processes, a config.json that stops loading keeps the last view and refuses writes", async () => {
    const home = trialHome();
    const assignments = inTaskProcesses(home);
    const change = changeArgument({ assignment: "compaction", provider: "openrouter", model: "big-1", effort: "high" });
    if (change === undefined) throw new Error("The change did not read.");
    const edited = await assignments.edit(change);
    expect(edited.ok && slotOf(edited.view, "compaction")?.declared).toEqual([{ provider: "openrouter", model: "big-1", effort: "high" }]);
    expect(written(home).compaction).toBeDefined();

    writeFileSync(join(home, "config.json"), "{ not json");
    const read = await assignments.read();
    if (!read.ok) throw new Error(read.reason);
    expect(read.notice).toContain("config.json could not be read");
    expect(slotOf(read, "compaction")?.bound).toBe(true);
    expect((await assignments.edit({ assignment: "compaction", provider: "openrouter", model: "small-1" })).ok).toBe(false);
    expect((await assignments.assignAll("openrouter", "small-1")).ok).toBe(false);
    expect(readFileSync(join(home, "config.json"), "utf8")).toBe("{ not json");

    expect(read.notice).toContain("Showing the last settings that loaded.");
    const fresh = await inTaskProcesses(home).read();
    if (!fresh.ok) throw new Error(fresh.reason);
    expect(fresh.notice).not.toContain("Showing the last settings");
    expect(slotOf(fresh, "compaction")?.bound).toBe(false);
});

test("a task that fails or answers a different request is reported, not thrown", async () => {
    const failing = new AssignmentService(trialHome(), () => Promise.reject(new Error("The task stopped without answering.")));
    expect(await failing.read()).toEqual({ ok: false, reason: "The task stopped without answering." });
    const crossed = new AssignmentService(trialHome(), async () => ({ kind: "edit", result: { ok: false, reason: "no" } }));
    expect(await crossed.read()).toEqual({ ok: false, reason: "The assignments task answered a different request." });
});

test("assignment tasks and answers of the wrong shape are not read", () => {
    for (const task of [
        null,
        { kind: "read" },
        { kind: "read", home: 1 },
        { kind: "edit", home: "/h", change: { assignment: "session" } },
        { kind: "assign-all", home: "/h", provider: "Open Router", model: "m" },
        { kind: "read", home: "/h", lastGood: { path: 1, config: {} } },
        { kind: "included-extensions", home: 1 },
        { kind: "write", home: "/h" },
    ]) {
        expect(parseAssignmentTask(task)).toBeUndefined();
    }
    for (const reply of [
        null,
        { kind: "read" },
        { kind: "read", result: { ok: true, slots: [{ id: "compaction" }] } },
        { kind: "edit", result: { ok: true, view: { ok: true, slots: [] } } },
        { kind: "assign-all", result: { ok: true, view: { ok: true, slots: [] }, favorite: false, assigned: [1] } },
        { kind: "read", result: { ok: false, reason: "no" }, lastGood: "config" },
        { kind: "included-extensions" },
        { kind: "included-extensions", result: { ok: true } },
        { kind: "included-extensions", result: { ok: true, disabled: [1] } },
        { kind: "included-extensions", result: { ok: true, disabled: [""] } },
        { kind: "included-extensions", result: { ok: true, disabled: ["x".repeat(MAX_INCLUDED_ID_CHARS + 1)] } },
        { kind: "included-extensions", result: { ok: true, disabled: Array.from({ length: MAX_DISABLED_INCLUDED + 1 }, (_, index) => `a.${index}`) } },
        { kind: "included-extensions", result: { ok: true, disabled: [], notice: 3 } },
        { kind: "included-extensions", result: { ok: false } },
        { kind: "read", result: { ok: true, disabled: [] } },
    ]) {
        expect(parseAssignmentTaskReply(reply)).toBeUndefined();
    }
});

test("@core the included-extensions task copies between processes and reports the ids config.json turns off", async () => {
    const task = { kind: "included-extensions" as const, home: "/h" };
    expect(parseAssignmentTask(JSON.parse(JSON.stringify(task)))).toEqual(task);
    expect(parseAssignmentTask(structuredClone(task))).toEqual(task);

    const none = inTaskProcesses(trialHome());
    expect(await none.readIncludedExtensions()).toEqual({ ok: true, disabled: [], experimental: {} });
    const some = inTaskProcesses(trialHome({ disabled_included_extensions: ["vera.btw", "vera.pair"], experimental: { projects: true } }));
    expect(await some.readIncludedExtensions()).toEqual({ ok: true, disabled: ["vera.btw", "vera.pair"], experimental: { projects: true } });
});

test("@core the included-extensions task keeps the last disabled list when config.json stops loading, and fails when there is none", async () => {
    const home = trialHome({ disabled_included_extensions: ["vera.btw"] });
    const store = new AssignmentStore(home);
    expect(store.readDisabledIncluded()).toEqual({ ok: true, disabled: ["vera.btw"], experimental: {} });
    writeFileSync(join(home, "config.json"), "{ not json");
    const kept = store.readDisabledIncluded();
    expect(kept.ok && kept.disabled).toEqual(["vera.btw"]);
    expect(kept.ok && kept.notice).toContain("config.json could not be read");

    const fresh = await inTaskProcesses(home).readIncludedExtensions();
    expect(fresh.ok).toBe(false);
});

test("an included-extensions answer to another request, or from a task that fails, is reported, not thrown", async () => {
    const crossed = new AssignmentService(trialHome(), async () => ({ kind: "read", result: { ok: false, reason: "no" } }));
    expect(await crossed.readIncludedExtensions()).toEqual({ ok: false, reason: "The assignments task answered a different request." });
    const failing = new AssignmentService(trialHome(), () => Promise.reject(new Error("The task stopped without answering.")));
    expect(await failing.readIncludedExtensions()).toEqual({ ok: false, reason: "The task stopped without answering." });
});

test("@core the extension-config task copies between processes and returns the configured entry", async () => {
    const home = trialHome();
    const extension = join(home, "web-search");
    mkdirSync(extension);
    writeFileSync(join(extension, "vera.extension.json"), JSON.stringify({
        id: "vera.web-search",
        version: "0.1.0",
        sdk: "1",
        entrypoint: "./extension.ts",
        capabilities: [],
    }));
    writeFileSync(join(extension, "extension.ts"), "");
    const seeded = JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as Record<string, unknown>;
    writeFileSync(join(home, "config.json"), JSON.stringify({
        ...seeded,
        extensions: [{ path: extension, config: { providers: ["exa", "brave"] } }],
    }));

    const task = { kind: "extension-config" as const, home, id: "vera.web-search" };
    expect(parseAssignmentTask(JSON.parse(JSON.stringify(task)))).toEqual(task);
    expect(parseAssignmentTask(structuredClone(task))).toEqual(task);
    expect(await inTaskProcesses(home).readExtensionConfig("vera.web-search"))
        .toEqual({ ok: true, config: { providers: ["exa", "brave"] } });
    expect(await inTaskProcesses(trialHome()).readExtensionConfig("vera.web-search"))
        .toEqual({ ok: true, config: {} });
});

test("extension-config tasks and answers of the wrong shape are not read", () => {
    for (const task of [
        { kind: "extension-config", home: "/h" },
        { kind: "extension-config", home: "/h", id: "" },
        { kind: "extension-config", home: "/h", id: "bad id!" },
        { kind: "extension-config", home: "/h", id: "x".repeat(MAX_INCLUDED_ID_CHARS + 1) },
        { kind: "extension-config", home: 1, id: "vera.web-search" },
    ]) {
        expect(parseAssignmentTask(task)).toBeUndefined();
    }
    for (const reply of [
        { kind: "extension-config" },
        { kind: "extension-config", result: { ok: true } },
        { kind: "extension-config", result: { ok: false } },
    ]) {
        expect(parseAssignmentTaskReply(reply)).toBeUndefined();
    }
});
