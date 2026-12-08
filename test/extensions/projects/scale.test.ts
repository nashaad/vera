import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ProjectsRequestName } from "../../../extensions/projects/request-names.ts";
import { openProjects, type ProjectsRuntime } from "../../../extensions/projects/runtime.ts";
import { applyProjectDescriptionEffect } from "../../../src/host/agent-registry/project-description.ts";
import type { AgentRegistry } from "../../../src/host/agent-registry.ts";
import { ProjectStore } from "../../../extensions/projects/store.ts";
import { ProjectRefusal } from "../../../extensions/projects/store/refusal.ts";
import type { ListProjectsResult, ProjectDescription, ProjectRecord } from "../../../extensions/projects/types.ts";
import type { JsonValue } from "../../../src/sdk/json.ts";

const PROJECTS = 1_000;
const SESSIONS = 10;
const VALUES = 4;
const RUNS = 30;
const WARMUPS = 3;
const WARM_BUDGET_MS = 50;
const DESCRIPTION_BYTES = 64 * 1024;
const DESCRIPTION_TEXT = "x".repeat(DESCRIPTION_BYTES);
const TEMPLATE_VERSION = hash("## Goals\n\n## Scope\n\n## Budget\n\n## Decisions\n");
const DESCRIPTION_VERSION = hash(DESCRIPTION_TEXT);

function hash(text: string): string {
    return createHash("sha256").update(text, "utf8").digest("hex");
}

interface Timing {
    readonly runs: number;
    readonly p50: number;
    readonly p95: number;
    readonly max: number;
}

interface ScaleReport {
    readonly projects: number;
    readonly sessions: number;
    readonly values: number;
    readonly descriptionBytes: number;
    readonly coldListMs: number;
    readonly coldForSessionMs: number;
    readonly timings: Record<string, Timing>;
    readonly refusedAtCaps: boolean;
}

test("projects: the record stays fast at ten times expected size", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vera-projects-scale-"));
    const profile = join(dir, "profile");
    mkdirSync(profile, { recursive: true });
    const root = join(profile, "projects");
    let clock = 1_765_000_000_000;
    const runtime = openProjects(profile, { now: () => clock++ });
    try {
        const ids: string[] = [];
        const sessionIds: string[] = [];
        const filled = PROJECTS - RUNS - WARMUPS;
        const fillStart = performance.now();
        for (let index = 0; index < filled; index += 1) {
            const tag = String(index).padStart(4, "0");
            const id = request<{ id: string }>(runtime, "create", {
                title: `Crow project ${tag}`,
                ask: index % 2 === 0 ? `north route ${tag}` : `south route ${tag}`,
            }).id;
            ids.push(id);
            const sessions: string[] = [];
            for (let session = 0; session < SESSIONS; session += 1) {
                const sessionId = `session-${tag}-${session}`;
                sessions.push(sessionId);
                if (session === 0) sessionIds.push(sessionId);
                request(runtime, "add-session", {
                    project_id: id,
                    session_id: sessionId,
                    role: "coordinator",
                });
            }
            request(runtime, "set-values", {
                project_id: id,
                set: Object.fromEntries(
                    Array.from({ length: VALUES }, (_, value) => [`project_${value}`, { value, by: "scale" }]),
                ),
            });
            for (const sessionId of sessions) {
                request(runtime, "set-values", {
                    project_id: id,
                    session_id: sessionId,
                    set: Object.fromEntries(
                        Array.from({ length: VALUES }, (_, value) => [`session_${value}`, { value, by: "scale" }]),
                    ),
                });
            }
            request(runtime, "set-description", {
                project_id: id,
                text: DESCRIPTION_TEXT,
                base_version: TEMPLATE_VERSION,
            });
        }
        const capId = ids[filled - 1]!;
        for (let session = SESSIONS; session < 100; session += 1) {
            request(runtime, "add-session", {
                project_id: capId,
                session_id: `session-cap-${session}`,
                role: "thread",
            });
        }
        for (let key = VALUES; key < 64; key += 1) {
            request(runtime, "set-values", {
                project_id: capId,
                set: { [`project_${key}`]: { value: key, by: "scale" } },
            });
        }
        const fillMs = performance.now() - fillStart;

        const timings: Record<string, Timing> = {};
        const createdIds: string[] = [];
        timings.create = measure(RUNS, () => {
            const id = request<{ id: string }>(runtime, "create", {
                title: `Crow project late ${createdIds.length}`,
            }).id;
            createdIds.push(id);
        });
        for (const id of createdIds) {
            request(runtime, "set-description", { project_id: id, text: DESCRIPTION_TEXT, base_version: TEMPLATE_VERSION });
        }
        ids.push(...createdIds);
        expect(readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory())).toHaveLength(PROJECTS);
        const refusedAtCaps = refusals(runtime, capId, ids[0]!);

        const cold = openProjects(profile, { now: () => clock++ });
        const coldStart = performance.now();
        const coldList = request<ListProjectsResult>(cold, "list", {});
        const coldListMs = performance.now() - coldStart;
        expect(coldList.total).toBe(PROJECTS);

        const coldMembership = openProjects(profile, { now: () => clock++ });
        const coldMembershipStart = performance.now();
        expect(request<{ project: null }>(coldMembership, "for-session", { session_id: "never-a-member" }))
            .toEqual({ project: null });
        const coldForSessionMs = performance.now() - coldMembershipStart;

        timings.warm_list = measure(RUNS, () => {
            expect(request<ListProjectsResult>(runtime, "list", {}).projects).toHaveLength(50);
        });
        timings.warm_list_sessions = measure(RUNS, () => {
            const page = request<ListProjectsResult>(runtime, "list", { sessions: true });
            expect(page.projects).toHaveLength(50);
            expect(page.projects.find((project) => project.id === capId)?.sessions).toHaveLength(100);
            const filledRows = page.projects.filter((project) => project.id !== capId && !createdIds.includes(project.id));
            expect(filledRows.length).toBeGreaterThan(0);
            expect(filledRows.every((project) => project.sessions?.length === SESSIONS)).toBe(true);
        });
        timings.filter_none = measure(RUNS, () => {
            expect(request<ListProjectsResult>(runtime, "list", { query: "zzz-no-such-project" }).total).toBe(0);
        });
        timings.filter_few = measure(RUNS, () => {
            expect(request<ListProjectsResult>(runtime, "list", { query: "Crow project 0777" }).total).toBe(1);
        });
        timings.filter_many = measure(RUNS, () => {
            expect(request<ListProjectsResult>(runtime, "list", { query: "north route" }).total).toBe(
                Math.ceil(filled / 2),
            );
        });
        timings.count = measure(RUNS, () => {
            const page = request<ListProjectsResult>(runtime, "list", { query: "north route", limit: 1 });
            expect(page.total).toBe(Math.ceil(filled / 2));
            expect(page.projects).toHaveLength(1);
            expect(page.next_cursor).not.toBeNull();
        });
        const getIds = Array.from({ length: RUNS }, (_, index) => ids[(index * 37) % PROJECTS]!);
        let getCounter = 0;
        timings.get = measure(RUNS, () => {
            const id = getIds[getCounter++ % getIds.length]!;
            expect(request<ProjectRecord>(runtime, "get", { id }).id).toBe(id);
        });
        let descriptionCounter = 0;
        timings.get_description = measure(RUNS, () => {
            const id = getIds[descriptionCounter++ % getIds.length]!;
            expect(request<ProjectDescription>(runtime, "get-description", { project_id: id }).text)
                .toHaveLength(DESCRIPTION_BYTES);
        });
        timings.hash_description = measure(RUNS, () => {
            hash(DESCRIPTION_TEXT);
        });
        const writeProject = ids[500]!;
        let writeVersion = DESCRIPTION_VERSION;
        let descriptionWrites = 0;
        timings.set_description = measure(RUNS, () => {
            descriptionWrites += 1;
            const text = `${DESCRIPTION_TEXT.slice(0, -1)}${descriptionWrites % 2 === 0 ? "a" : "b"}`;
            const result = request<{ version: string; updated_at: number }>(runtime, "set-description", {
                project_id: writeProject,
                text,
                base_version: writeVersion,
            });
            writeVersion = result.version;
        });
        const lookupIds = Array.from({ length: RUNS }, (_, index) => sessionIds[(index * 23) % sessionIds.length]!);
        let lookupCounter = 0;
        timings.for_session = measure(RUNS, () => {
            const sessionId = lookupIds[lookupCounter++ % lookupIds.length]!;
            expect(request<{ project: { id: string } | null }>(runtime, "for-session", { session_id: sessionId })
                .project).not.toBeNull();
        });
        let absentCounter = 0;
        timings.for_session_non_member = measure(RUNS, () => {
            expect(request<{ project: null }>(runtime, "for-session", { session_id: `absent-${absentCounter++}` }))
                .toEqual({ project: null });
        });
        const ownedAsk = Array.from({ length: 100 }, (_, index) => index % 2 === 0
            ? sessionIds[(index * 41) % sessionIds.length]!
            : `unowned-${index}`);
        timings.owned_sessions = measure(RUNS, () => {
            expect(request<{ owned: string[] }>(runtime, "owned-sessions", { session_ids: ownedAsk }).owned.length)
                .toBeGreaterThan(0);
        });
        timings.owned_sessions_within = measure(RUNS, () => {
            request<{ owned: string[] }>(runtime, "owned-sessions", { session_ids: ownedAsk, within: 200 });
        });
        let addCounter = 0;
        const addProject = ids[600]!;
        timings.add_session = measure(RUNS, () => {
            request(runtime, "add-session", {
                project_id: addProject,
                session_id: `post-fill-${addCounter++}`,
                role: "thread",
            });
        });
        const writeValuesProject = ids[601]!;
        let valueCounter = 0;
        timings.set_values = measure(RUNS, () => {
            valueCounter += 1;
            request(runtime, "set-values", {
                project_id: writeValuesProject,
                set: { [`post_${valueCounter}`]: { value: valueCounter, by: "scale" } },
            });
        });
        const recordPaths = ids.map((id) => join(root, id, "project.json"));
        timings.stat_pass = measure(RUNS, () => {
            for (const path of recordPaths) statSync(path);
        });
        timings.get_cap_project = measure(RUNS, () => {
            expect(request<ProjectRecord>(runtime, "get", { id: capId }).sessions).toHaveLength(100);
        });
        let reportCounter = 0;
        timings.report_thread = measure(RUNS, () => {
            reportCounter += 1;
            request(runtime, "report-thread", {
                project_id: capId,
                session_id: "session-cap-10",
                status: reportCounter % 2 === 0 ? "working" : "needs_you",
                summary: `Report ${reportCounter} on the cap project.`,
            });
        });
        timings.mark_thread_read = measure(RUNS, () => {
            request(runtime, "mark-thread-read", {
                project_id: capId,
                session_id: "session-cap-10",
            });
        });
        timings.set_thread_resolved = measure(RUNS, () => {
            reportCounter += 1;
            request(runtime, "set-thread-resolved", {
                project_id: capId,
                session_id: "session-cap-10",
                resolved: reportCounter % 2 === 0,
            });
        });

        const hostRegistry = {
            options: {
                projectRequest: async (name: string, payload: unknown) =>
                    runtime.handle(name as ProjectsRequestName, payload as JsonValue),
            },
        } as unknown as AgentRegistry;
        const hostSession = sessionIds[0]!;
        const hostRead = () => applyProjectDescriptionEffect(
            hostRegistry,
            hostSession,
            { type: "read_description" },
            new AbortController().signal,
        );
        timings.host_read_description = await measureAsync(RUNS, async () => {
            const result = await hostRead();
            expect(result.kind).toBe("output");
            if (result.kind === "output") expect(result.isError).toBe(false);
        });
        let hostVersion = "";
        const initialHostRead = await hostRead();
        if (initialHostRead.kind === "output" && !initialHostRead.isError) {
            hostVersion = (JSON.parse(initialHostRead.output) as { version: string }).version;
        }
        expect(hostVersion).toHaveLength(64);
        let hostWrites = 0;
        timings.host_write_description = await measureAsync(RUNS, async () => {
            hostWrites += 1;
            const text = `${DESCRIPTION_TEXT.slice(0, -1)}${hostWrites % 2 === 0 ? "c" : "d"}`;
            const result = await applyProjectDescriptionEffect(
                hostRegistry,
                hostSession,
                { type: "write_description", text, baseVersion: hostVersion },
                new AbortController().signal,
            );
            expect(result.kind).toBe("output");
            if (result.kind === "output") {
                expect(result.isError).toBe(false);
                hostVersion = (JSON.parse(result.output) as { version: string }).version;
            }
        });

        const direct = new ProjectStore(profile, { now: () => clock++ });
        expect(direct.getDescription(ids[0]!).text).toHaveLength(DESCRIPTION_BYTES);
        direct.dispose();

        const descriptionPaths = ids.map((id) => join(root, id, "description.md"));
        for (const path of descriptionPaths) {
            rmSync(path, { force: true });
            symlinkSync("description.md", path);
        }
        const loopStore = new ProjectStore(profile, { now: () => clock++ });
        expect(loopStore.list({}).total).toBe(PROJECTS);
        expect(loopStore.get(ids[0]!).id).toBe(ids[0]!);
        expect(loopStore.forSession(sessionIds[0]!).project).not.toBeNull();
        expect(() => loopStore.getDescription(ids[0]!)).toThrow("is not a regular file");
        loopStore.dispose();

        for (const path of descriptionPaths) {
            rmSync(path, { force: true });
            mkdirSync(path);
        }
        const directoryStore = new ProjectStore(profile, { now: () => clock++ });
        expect(directoryStore.list({}).total).toBe(PROJECTS);
        expect(directoryStore.get(ids[0]!).id).toBe(ids[0]!);
        expect(directoryStore.forSession(sessionIds[0]!).project).not.toBeNull();
        expect(() => directoryStore.getDescription(ids[0]!)).toThrow("is not a regular file");
        directoryStore.dispose();

        const report: ScaleReport = {
            projects: PROJECTS,
            sessions: SESSIONS,
            values: VALUES,
            descriptionBytes: DESCRIPTION_BYTES,
            coldListMs,
            coldForSessionMs,
            timings,
            refusedAtCaps,
        };
        console.log(`projects scale ${JSON.stringify(report)}`);
        console.log(`projects scale fill ${fillMs.toFixed(1)} ms`);
        for (const timing of Object.values(timings)) {
            expect(timing.p95).toBeLessThanOrEqual(WARM_BUDGET_MS);
        }
        expect(coldListMs).toBeLessThan(250);
        expect(coldForSessionMs).toBeLessThan(250);
        cold.dispose();
        coldMembership.dispose();
    } finally {
        runtime.dispose();
        rmSync(dir, { recursive: true, force: true });
    }
}, 180_000);

function request<T = unknown>(runtime: ProjectsRuntime, name: ProjectsRequestName, payload?: JsonValue): T {
    return runtime.handle(name, payload) as unknown as T;
}

async function measureAsync(runs: number, action: () => Promise<void>): Promise<Timing> {
    for (let index = 0; index < WARMUPS; index += 1) await action();
    const samples: number[] = [];
    for (let index = 0; index < runs; index += 1) {
        const start = performance.now();
        await action();
        samples.push(performance.now() - start);
    }
    samples.sort((left, right) => left - right);
    const at = (fraction: number): number =>
        samples[Math.min(samples.length - 1, Math.floor(fraction * samples.length))]!;
    return { runs, p50: at(0.5), p95: at(0.95), max: samples[samples.length - 1]! };
}

function measure(runs: number, action: () => void): Timing {
    for (let index = 0; index < WARMUPS; index += 1) action();
    const samples: number[] = [];
    for (let index = 0; index < runs; index += 1) {
        const start = performance.now();
        action();
        samples.push(performance.now() - start);
    }
    samples.sort((left, right) => left - right);
    const at = (fraction: number): number =>
        samples[Math.min(samples.length - 1, Math.floor(fraction * samples.length))]!;
    return { runs, p50: at(0.5), p95: at(0.95), max: samples[samples.length - 1]! };
}

function refusals(runtime: ProjectsRuntime, capId: string, firstId: string): boolean {
    expect(refusal(() => request(runtime, "create", { title: "over the cap" }))).toBe(409);
    expect(refusal(() => request(runtime, "add-session", {
        project_id: capId,
        session_id: "one-too-many",
        role: "thread",
    }))).toBe(409);
    expect(refusal(() => request(runtime, "set-values", {
        project_id: capId,
        set: { one_too_many: { value: 1, by: "scale" } },
    }))).toBe(409);
    expect(request<ProjectRecord>(runtime, "get", { id: firstId }).id).toBe(firstId);
    return true;
}

function refusal(run: () => unknown): number {
    try {
        run();
    } catch (error) {
        if (error instanceof ProjectRefusal) return error.status;
        throw error;
    }
    throw new Error("Expected a ProjectRefusal");
}
