import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AgentRegistry } from "../../src/host/agent-registry.ts";
import { createConsumerRegistry } from "../../src/host/consumers.ts";
import { InboxDeliveryCoordinator } from "../../src/host/inbox-delivery.ts";
import { startSessionHost } from "../../src/host/session-host.ts";
import { sessionEndpoint } from "../../src/host/session-host/endpoint.ts";
import { StartupFindings } from "../../src/host/startup-findings.ts";
import { createAuthStorage } from "../../src/providers/auth-storage.ts";
import { Inbox } from "../../src/store/inbox.ts";
import { SessionStore } from "../../src/store/session-store.ts";
import {
    readHostModelSettingsForSession,
    sessionContextArgs,
    updateHostOverrides,
    subagentWindowSettings,
} from "../../src/host/agent-registry/settings.ts";
import { settingsForClient } from "../../src/host/agent-registry/helpers.ts";
import type { AgentRegistryOptions } from "../../src/host/agent-registry/support.ts";
import type { HostModelCatalogSettings } from "../../src/host/model-catalog-settings.ts";
import {
    DEFAULT_COORDINATOR_CONTEXT_LIMIT,
    VERA_CONFIG_SCHEMA_VERSION,
} from "../../src/config.ts";
import { effectiveVeraConfigValue } from "../../src/config/effective.ts";
import type { ConfiguredOverrides } from "../../src/engine/override-rows.ts";
import { COORDINATOR_AGENT, THREAD_AGENT } from "../../extensions/projects/agents.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";

const GLOBAL = 100_000;
const GOOD = {
    schema_version: VERA_CONFIG_SCHEMA_VERSION,
    provider: "openrouter",
    model: "example/model",
};

function fauxModels(contextWindow?: number) {
    return [{
        provider: "faux",
        model: "test",
        label: "test",
        description: "test",
        ...(contextWindow === undefined ? {} : { contextWindow }),
    }];
}

type RegOptions = {
    contextLimit?: () => number | undefined;
    coordinatorContextLimit?: () => number | undefined;
    configuredOverrides?: () => ConfiguredOverrides;
    projectRequest?: AgentRegistryOptions["projectRequest"];
    sessionPathForId?: AgentRegistryOptions["sessionPathForId"];
    updateCoordinatorContextLimit?: AgentRegistryOptions["updateCoordinatorContextLimit"];
    updateOverrides?: AgentRegistryOptions["updateOverrides"];
};

function makeRegistry(options: RegOptions) {
    return new AgentRegistry({
        createAdapter: () => new FauxAdapter([]),
        model: "faux/test",
        approvalMode: "auto",
        registeredAgents: [COORDINATOR_AGENT, THREAD_AGENT],
        ...options,
    });
}

async function resolveSession(
    root: string,
    agentName: string,
    options: RegOptions,
    projectRole?: "coordinator" | "thread",
) {
    const registry = makeRegistry(options);
    try {
        await registry.create({
            id: "s",
            workspace: root,
            sessionPath: join(root, "s.jsonl"),
            ...(projectRole === undefined ? {} : { projectRole }),
        });
        await registry.selectAgentFor("s", agentName);
        const entry = registry.agents.get("s");
        expect(entry).toBeDefined();
        expect(entry?.projectRole).toBe(projectRole);
        return sessionContextArgs(registry, entry!);
    } finally {
        await registry.close();
    }
}

const WORKER_CONFIG = {
    schema_version: VERA_CONFIG_SCHEMA_VERSION,
    provider: "openrouter",
    model: "faux/test",
    approval_mode: "auto",
    experimental: { projects: true },
} as const;

async function openWorkerHost(home: string) {
    const inbox = Inbox.open(join(home, "inbox.db"));
    const delivery = new InboxDeliveryCoordinator(createConsumerRegistry(inbox));
    const host = await startSessionHost({
        sessions: "all",
        config: WORKER_CONFIG,
        currentConfig: () => WORKER_CONFIG,
        currentReachability: () => () => true,
        home,
        configPath: join(home, "config.json"),
        cacheDirectory: join(home, "catalog"),
        sessionDirectory: join(home, "sessions"),
        sessionIdentityReservationRoot: home,
        blockedDirectory: join(home, "blocked"),
        modelFailureLedgerPath: join(home, "failures.jsonl"),
        authStorage: createAuthStorage({ path: join(home, "auth.json") }),
        createAdapter: () => new FauxAdapter([]),
        hostLog: () => {},
        startupLog: () => {},
        startupFindings: new StartupFindings(),
        sessionWorker: true,
        timed: async (_phase, run) => await run(),
        createServices: () => ({ models: {}, inboxDelivery: delivery }),
        turnsHeld: () => false,
        inboxActorForSession: () => null,
        annexUrl: () => undefined,
        forgetRestartRecords: () => {},
        recentScheduleRuns: () => [],
        onWorkChanged: () => () => {},
    });
    host.startStorage();
    return {
        host,
        async close() {
            try {
                await host.close();
            } finally {
                delivery.close();
                inbox.close();
            }
        },
    };
}

function withTempDir(name: string, run: (root: string) => Promise<void>) {
    return async () => {
        const root = await mkdtemp(join(tmpdir(), name));
        try {
            await run(root);
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    };
}

test("@core a coordinator ignores the global context limit and uses the default", withTempDir(
    "vera-coord-default-",
    async (root) => {
        const resolved = await resolveSession(root, "coordinator", {
            contextLimit: () => GLOBAL,
            configuredOverrides: () => ({ contextLimit: GLOBAL }),
        }, "coordinator");
        expect(resolved.contextLimit).toBe(DEFAULT_COORDINATOR_CONTEXT_LIMIT);
        expect(resolved.contextLimit).not.toBe(GLOBAL);
        expect(resolved.contextConfigured).toBeUndefined();
        expect(resolved.configured?.contextLimit).toBe(GLOBAL);
        expect(resolved.contextScope).toBe("coordinator");
    },
));

test("@core the coordinator context key caps a coordinator", withTempDir(
    "vera-coord-cap-",
    async (root) => {
        const resolved = await resolveSession(root, "coordinator", {
            contextLimit: () => GLOBAL,
            coordinatorContextLimit: () => 50_000,
            configuredOverrides: () => ({ contextLimit: GLOBAL }),
        }, "coordinator");
        expect(resolved.contextLimit).toBe(50_000);
        expect(resolved.contextConfigured).toBe(50_000);
        expect(resolved.configured?.contextLimit).toBe(GLOBAL);
    },
));

test("@core a worker-owned session's role comes from its stored header", withTempDir(
    "vera-coord-worker-role-",
    async (root) => {
        const sessionPath = join(root, "worker.jsonl");
        const store = await SessionStore.create(sessionPath, {
            sessionId: "worker",
            cwd: root,
            projectRole: "coordinator",
        });
        expect(store.projectRole()).toBe("coordinator");
        const migratedPath = join(root, "migrated.jsonl");
        const migrated = await SessionStore.create(migratedPath, {
            sessionId: "migrated",
            cwd: root,
        });
        await migrated.setProjectRole("coordinator");
        const registry = makeRegistry({
            contextLimit: () => GLOBAL,
            coordinatorContextLimit: () => 50_000,
            configuredOverrides: () => ({ contextLimit: GLOBAL }),
            sessionPathForId: (id) => (id === "worker" ? sessionPath : join(root, `${id}.jsonl`)),
        });
        try {
            expect(registry.agents.get("worker")).toBeUndefined();
            const settings = await readHostModelSettingsForSession(registry, root, "worker");
            expect(settings.contextScope).toBe("coordinator");
            expect(settings.contextLimit).toBe(50_000);
            expect(settings.overrides?.rows.find((row) => row.key === "contextLimit"))
                .toMatchObject({ value: 50_000, source: "configured" });
            const storedRole = await readHostModelSettingsForSession(registry, root, "migrated");
            expect(storedRole.contextScope).toBe("coordinator");
        } finally {
            await registry.close();
        }
    },
));

test("@core saving a worker-owned coordinator's limit answers with the coordinator scope", withTempDir(
    "vera-coord-worker-save-",
    async (root) => {
        const sessionPath = join(root, "worker.jsonl");
        await SessionStore.create(sessionPath, {
            sessionId: "worker",
            cwd: root,
            projectRole: "coordinator",
        });
        let coordinatorLimit = 50_000;
        const globalWrites: unknown[] = [];
        const registry = makeRegistry({
            contextLimit: () => GLOBAL,
            coordinatorContextLimit: () => coordinatorLimit,
            configuredOverrides: () => ({ contextLimit: GLOBAL }),
            sessionPathForId: (id) => join(root, `${id}.jsonl`),
            updateCoordinatorContextLimit: async (limit) => {
                coordinatorLimit = limit ?? DEFAULT_COORDINATOR_CONTEXT_LIMIT;
            },
            updateOverrides: async (patch) => {
                globalWrites.push(patch);
            },
        });
        try {
            expect(registry.agents.get("worker")).toBeUndefined();
            const saved = await updateHostOverrides(
                registry,
                { contextLimit: 200_000 },
                root,
                "worker",
            ) as HostModelCatalogSettings | undefined;
            expect(coordinatorLimit).toBe(200_000);
            expect(globalWrites).toEqual([]);
            expect(saved?.contextScope).toBe("coordinator");
            expect(saved?.contextLimit).toBe(200_000);
        } finally {
            await registry.close();
        }
    },
));

test("@core a coordinator's client settings keep the global override row", withTempDir(
    "vera-coord-client-rows-",
    async (root) => {
        const registry = makeRegistry({
            contextLimit: () => GLOBAL,
            coordinatorContextLimit: () => 50_000,
            configuredOverrides: () => ({ contextLimit: GLOBAL }),
        });
        try {
            await registry.create({
                id: "s",
                workspace: root,
                sessionPath: join(root, "s.jsonl"),
                projectRole: "coordinator",
            });
            const entry = registry.agents.get("s");
            expect(entry).toBeDefined();
            const context = sessionContextArgs(registry, entry!);
            const client = settingsForClient(
                entry!.modelSettings,
                "faux",
                {},
                [],
                [],
                undefined,
                undefined,
                undefined,
                context.contextLimit,
                context.configured,
                undefined,
                undefined,
                undefined,
                context.contextScope,
            );
            expect(client.contextLimit).toBe(50_000);
            expect(client.contextScope).toBe("coordinator");
            expect(client.overrides?.rows.find((row) => row.key === "contextLimit"))
                .toMatchObject({ value: GLOBAL, source: "configured" });
        } finally {
            await registry.close();
        }
    },
));

test("@core a session named coordinator outside a project follows the global limit", withTempDir(
    "vera-coord-name-",
    async (root) => {
        const resolved = await resolveSession(root, "coordinator", {
            contextLimit: () => GLOBAL,
            coordinatorContextLimit: () => 50_000,
            configuredOverrides: () => ({ contextLimit: GLOBAL }),
            projectRequest: async () => ({ project: null }),
        });
        expect(resolved.contextLimit).toBe(GLOBAL);
        expect(resolved.configured?.contextLimit).toBe(GLOBAL);
    },
));

test("@core a thread keeps the global context limit", withTempDir(
    "vera-coord-thread-",
    async (root) => {
        const resolved = await resolveSession(root, "thread", {
            contextLimit: () => GLOBAL,
            coordinatorContextLimit: () => 50_000,
            configuredOverrides: () => ({ contextLimit: GLOBAL }),
        }, "thread");
        expect(resolved.contextLimit).toBe(GLOBAL);
        expect(resolved.configured?.contextLimit).toBe(GLOBAL);
    },
));

test("@core a coordinator resumed with the projects extension unavailable keeps its stored role", withTempDir(
    "vera-coord-resume-",
    async (root) => {
        const sessionPath = join(root, "s.jsonl");
        const first = makeRegistry({
            contextLimit: () => GLOBAL,
            coordinatorContextLimit: () => 50_000,
            configuredOverrides: () => ({ contextLimit: GLOBAL }),
        });
        try {
            await first.create({
                id: "s",
                workspace: root,
                sessionPath,
                projectRole: "coordinator",
            });
            await first.selectAgentFor("s", "coordinator");
            const headerLine = (await readFile(sessionPath, "utf8")).split("\n", 1)[0]!;
            expect((JSON.parse(headerLine) as { projectRole?: string }).projectRole)
                .toBe("coordinator");
        } finally {
            await first.close();
        }

        let lookups = 0;
        const hung = makeRegistry({
            contextLimit: () => GLOBAL,
            coordinatorContextLimit: () => 50_000,
            configuredOverrides: () => ({ contextLimit: GLOBAL }),
            projectRequest: () => {
                lookups += 1;
                return new Promise(() => {});
            },
        });
        try {
            const started = performance.now();
            await hung.resume({ sessionPath });
            expect(performance.now() - started).toBeLessThan(500);
            const entry = hung.agents.get("s");
            expect(entry?.selectedAgent?.name).toBe("coordinator");
            expect(entry?.projectRole).toBe("coordinator");
            expect(sessionContextArgs(hung, entry!).contextLimit).toBe(50_000);
            expect(lookups).toBe(0);
        } finally {
            await hung.close();
        }

        const absent = makeRegistry({
            contextLimit: () => GLOBAL,
            coordinatorContextLimit: () => 50_000,
            configuredOverrides: () => ({ contextLimit: GLOBAL }),
        });
        try {
            await absent.resume({ sessionPath });
            const entry = absent.agents.get("s");
            expect(entry?.projectRole).toBe("coordinator");
            expect(sessionContextArgs(absent, entry!).contextLimit).toBe(50_000);
        } finally {
            await absent.close();
        }
    },
));

test("@core an ordinary session resumed never asks the projects extension", withTempDir(
    "vera-coord-plain-",
    async (root) => {
        const sessionPath = join(root, "s.jsonl");
        const first = makeRegistry({
            contextLimit: () => GLOBAL,
            coordinatorContextLimit: () => 50_000,
            configuredOverrides: () => ({ contextLimit: GLOBAL }),
        });
        try {
            await first.create({ id: "s", workspace: root, sessionPath });
            await first.agents.get("s")!.store.materialize();
        } finally {
            await first.close();
        }

        let lookups = 0;
        const resumed = makeRegistry({
            contextLimit: () => GLOBAL,
            coordinatorContextLimit: () => 50_000,
            configuredOverrides: () => ({ contextLimit: GLOBAL }),
            projectRequest: async () => {
                lookups += 1;
                return { project: null };
            },
        });
        try {
            await resumed.resume({ sessionPath });
            const entry = resumed.agents.get("s");
            expect(entry?.projectRole).toBeUndefined();
            expect(sessionContextArgs(resumed, entry!).contextLimit).toBe(GLOBAL);
            expect(lookups).toBe(0);
        } finally {
            await resumed.close();
        }
    },
));

test("@core a pre-change coordinator session asks the project record once and stores the answer", withTempDir(
    "vera-coord-legacy-",
    async (root) => {
        const sessionPath = join(root, "s.jsonl");
        const store = await SessionStore.create(sessionPath, { sessionId: "s", cwd: root });
        await store.materialize();
        let lookups = 0;
        const unavailable = makeRegistry({
            contextLimit: () => GLOBAL,
            coordinatorContextLimit: () => 50_000,
            configuredOverrides: () => ({ contextLimit: GLOBAL }),
            projectRequest: async () => {
                throw new Error("projects extension is unavailable");
            },
        });
        try {
            await unavailable.resume({ sessionPath });
            expect(unavailable.agents.get("s")?.projectRole).toBeUndefined();
        } finally {
            await unavailable.close();
        }
        const afterFailure = await SessionStore.open(sessionPath);
        expect(afterFailure.projectRole()).toBeUndefined();

        const options: RegOptions = {
            contextLimit: () => GLOBAL,
            coordinatorContextLimit: () => 50_000,
            configuredOverrides: () => ({ contextLimit: GLOBAL }),
            projectRequest: async (name) => {
                lookups += 1;
                expect(name).toBe("for-session");
                return { project: { id: "p", title: "Project", role: "coordinator" } };
            },
        };
        const first = makeRegistry(options);
        try {
            await first.resume({ sessionPath });
            const entry = first.agents.get("s");
            expect(entry?.projectRole).toBe("coordinator");
            expect(sessionContextArgs(first, entry!).contextLimit).toBe(50_000);
        } finally {
            await first.close();
        }
        const stored = await SessionStore.open(sessionPath);
        expect(stored.projectRole()).toBe("coordinator");

        const second = makeRegistry(options);
        try {
            await second.resume({ sessionPath });
            const entry = second.agents.get("s");
            expect(entry?.projectRole).toBe("coordinator");
            expect(sessionContextArgs(second, entry!).contextLimit).toBe(50_000);
        } finally {
            await second.close();
        }
        expect(lookups).toBe(1);
    },
));

test("@core a legacy session resumed with a hung projects lookup is bounded by the lookup deadline", withTempDir(
    "vera-coord-hung-",
    async (root) => {
        const sessionPath = join(root, "s.jsonl");
        const store = await SessionStore.create(sessionPath, { sessionId: "s", cwd: root });
        await store.materialize();
        let lookups = 0;
        const hung = makeRegistry({
            contextLimit: () => GLOBAL,
            coordinatorContextLimit: () => 50_000,
            configuredOverrides: () => ({ contextLimit: GLOBAL }),
            projectRequest: (_name, _args, signal) => new Promise((_resolve, reject) => {
                lookups += 1;
                signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
            }),
        });
        try {
            const started = performance.now();
            await hung.resume({ sessionPath });
            const elapsed = performance.now() - started;
            console.log(`hung projects lookup resume: ${elapsed.toFixed(0)} ms`);
            expect(elapsed).toBeLessThan(6_500);
            expect(lookups).toBe(1);
            const entry = hung.agents.get("s");
            expect(entry?.projectRole).toBeUndefined();
            expect(sessionContextArgs(hung, entry!).contextLimit).toBe(GLOBAL);
        } finally {
            await hung.close();
        }
        expect((await SessionStore.open(sessionPath)).projectRole()).toBeUndefined();
    },
), 15_000);

test("@core a worker-mode host migrates a pre-change coordinator from its project record", withTempDir(
    "vera-coord-worker-",
    async (root) => {
        let first: Awaited<ReturnType<typeof openWorkerHost>> | undefined;
        let second: Awaited<ReturnType<typeof openWorkerHost>> | undefined;
        try {
            first = await openWorkerHost(root);
            const request = first.host.registry.options.projectRequest!;
            const created = await request("create", {
                title: "Crow",
                ask: "Where did the buttons go?",
            }, AbortSignal.timeout(5_000)) as { id: string };

            await sessionEndpoint(first.host).create({
                id: "created",
                workspace: root,
                projectRole: "coordinator",
            });
            const createdEntry = first.host.registry.agents.get("created")!;
            expect(createdEntry.projectRole).toBe("coordinator");
            expect(sessionContextArgs(first.host.registry, createdEntry).contextLimit)
                .toBe(DEFAULT_COORDINATOR_CONTEXT_LIMIT);

            const resumedPath = join(root, "sessions", "resumed.jsonl");
            const legacy = await SessionStore.create(resumedPath, { sessionId: "resumed", cwd: root });
            await legacy.materialize();
            await request("add-session", {
                project_id: created.id,
                session_id: "resumed",
                role: "coordinator",
            }, AbortSignal.timeout(5_000));
            await first.close();
            first = undefined;

            second = await openWorkerHost(root);
            await second.host.registry.resume({ sessionPath: resumedPath });
            const resumedEntry = second.host.registry.agents.get("resumed")!;
            expect(resumedEntry.projectRole).toBe("coordinator");
            expect(sessionContextArgs(second.host.registry, resumedEntry).contextLimit)
                .toBe(DEFAULT_COORDINATOR_CONTEXT_LIMIT);
        } finally {
            await second?.close();
            await first?.close();
        }
    },
));

test("@core a config change pushes fresh limits to a live turn worker", withTempDir(
    "vera-coord-live-config-",
    async (root) => {
        let contextLimit = GLOBAL;
        let coordinatorContextLimit = 50_000;
        const registry = makeRegistry({
            contextLimit: () => contextLimit,
            coordinatorContextLimit: () => coordinatorContextLimit,
            configuredOverrides: () => ({ contextLimit }),
        });
        try {
            await registry.create({
                id: "s",
                workspace: root,
                sessionPath: join(root, "s.jsonl"),
                projectRole: "coordinator",
                agentName: "coordinator",
            });
            const entry = registry.agents.get("s")!;
            const pushes: {
                readonly modelSettings?: { readonly contextLimit?: number };
                readonly subagentWindowSettings?: { readonly contextLimit?: number };
            }[] = [];
            (entry as unknown as {
                worker: { pushState(state: (typeof pushes)[number]): void };
            }).worker = { pushState: (state) => pushes.push(state) };

            contextLimit = 120_000;
            coordinatorContextLimit = 160_000;
            registry.applyConfigChange({
                schema_version: VERA_CONFIG_SCHEMA_VERSION,
                provider: "faux",
                model: "faux/test",
                approval_mode: "auto",
            });

            expect(pushes).toHaveLength(1);
            expect(pushes[0]?.subagentWindowSettings?.contextLimit).toBe(120_000);
            expect(pushes[0]?.modelSettings?.contextLimit).toBe(160_000);
            expect(sessionContextArgs(registry, entry).contextLimit).toBe(160_000);
        } finally {
            await registry.close();
        }
    },
));

test("@core a coordinator subagent resolves and inherits the global limit", withTempDir(
    "vera-coord-subagent-",
    async (root) => {
        const registry = makeRegistry({
            contextLimit: () => GLOBAL,
            configuredOverrides: () => ({ contextLimit: GLOBAL }),
        });
        try {
            await registry.create({
                id: "s",
                workspace: root,
                sessionPath: join(root, "s.jsonl"),
                projectRole: "coordinator",
            });
            await registry.selectAgentFor("s", "coordinator");
            const parent = registry.agents.get("s")!;
            expect(sessionContextArgs(registry, parent).contextLimit)
                .toBe(DEFAULT_COORDINATOR_CONTEXT_LIMIT);
            expect(subagentWindowSettings(registry, { provider: "faux", model: "test" }).contextLimit)
                .toBe(GLOBAL);

            const child = await registry.createWithKind(
                { workspace: root, sessionPath: join(root, "child.jsonl") },
                "background",
                { approvalMode: "auto", parentId: "s" },
            );
            const childEntry = registry.agents.get(child.id);
            expect(childEntry?.parentId).toBe("s");
            expect(sessionContextArgs(registry, childEntry!).contextLimit).toBe(GLOBAL);
        } finally {
            await registry.close();
        }
    },
));

test("@core a non-project subagent keeps the global limit", withTempDir(
    "vera-coord-plain-subagent-",
    async (root) => {
        const registry = makeRegistry({
            contextLimit: () => GLOBAL,
            coordinatorContextLimit: () => 50_000,
            configuredOverrides: () => ({ contextLimit: GLOBAL }),
        });
        try {
            await registry.create({
                id: "s",
                workspace: root,
                sessionPath: join(root, "s.jsonl"),
            });
            const parent = registry.agents.get("s")!;
            expect(parent.projectRole).toBeUndefined();
            expect(sessionContextArgs(registry, parent).contextLimit).toBe(GLOBAL);
            expect(subagentWindowSettings(registry, { provider: "faux", model: "test" }).contextLimit)
                .toBe(GLOBAL);

            const child = await registry.createWithKind(
                { workspace: root, sessionPath: join(root, "child.jsonl") },
                "background",
                { approvalMode: "auto", parentId: "s" },
            );
            const childEntry = registry.agents.get(child.id);
            expect(childEntry?.parentId).toBe("s");
            expect(childEntry?.projectRole).toBeUndefined();
            expect(sessionContextArgs(registry, childEntry!).contextLimit).toBe(GLOBAL);
        } finally {
            await registry.close();
        }
    },
));

test("@core a coordinator window is capped by a smaller model window", () => {
    const clamp = (contextWindow: number | undefined) => settingsForClient(
        { provider: "faux", model: "test" },
        "faux",
        {},
        fauxModels(contextWindow),
        [],
        undefined,
        undefined,
        undefined,
        DEFAULT_COORDINATOR_CONTEXT_LIMIT,
        { contextLimit: DEFAULT_COORDINATOR_CONTEXT_LIMIT },
    );
    expect(clamp(200_000).contextWindow).toBe(200_000);
    expect(clamp(800_000).contextWindow).toBe(DEFAULT_COORDINATOR_CONTEXT_LIMIT);
    const unknown = clamp(undefined);
    expect(unknown.contextWindow).toBeUndefined();
    expect(unknown.contextLimit).toBe(DEFAULT_COORDINATOR_CONTEXT_LIMIT);
});

test("@core a config change pushes only to sessions whose pushed state changed", withTempDir(
    "vera-coord-skip-",
    async (root) => {
        let contextLimit: number | undefined = GLOBAL;
        let coordinatorContextLimit: number | undefined = 50_000;
        const registry = makeRegistry({
            contextLimit: () => contextLimit,
            coordinatorContextLimit: () => coordinatorContextLimit,
            configuredOverrides: () => ({ contextLimit: GLOBAL }),
        });
        try {
            const ids = ["plain", "plain-2", "coordinator"] as const;
            for (const id of ids) {
                await registry.create({
                    id,
                    workspace: root,
                    sessionPath: join(root, `${id}.jsonl`),
                    ...(id === "coordinator" ? { projectRole: "coordinator" as const } : {}),
                });
            }
            const pushes = new Map<string, number>();
            for (const id of ids) {
                pushes.set(id, 0);
                const entry = registry.agents.get(id)!;
                (entry as unknown as { worker: { pushState(state: unknown): void } }).worker = {
                    pushState: () => pushes.set(id, (pushes.get(id) ?? 0) + 1),
                };
            }
            const config = {
                schema_version: 1 as const,
                provider: "faux" as const,
                model: "faux/test",
                approval_mode: "auto" as const,
            };
            const counts = () => [pushes.get("plain"), pushes.get("plain-2"), pushes.get("coordinator")];

            registry.applyConfigChange(config);
            expect(counts()).toEqual([1, 1, 1]);

            registry.applyConfigChange(config);
            expect(counts()).toEqual([1, 1, 1]);

            coordinatorContextLimit = 80_000;
            registry.applyConfigChange(config);
            expect(counts()).toEqual([1, 1, 2]);

            contextLimit = 120_000;
            registry.applyConfigChange(config);
            expect(counts()).toEqual([2, 2, 3]);
        } finally {
            await registry.close();
        }
    },
));

test("@core a config push at 1,000 sessions stays under the host-thread budget", async () => {
    const config = {
        schema_version: 1 as const,
        provider: "faux" as const,
        model: "faux/test",
        approval_mode: "auto" as const,
    };
    const median = (runs: number[]) => [...runs].sort((a, b) => a - b)[Math.floor(runs.length / 2)]!;
    const measure = (run: () => void) => median(Array.from({ length: 5 }, () => {
        const start = performance.now();
        run();
        return performance.now() - start;
    }));

    for (const count of [400, 1_000]) {
        const root = await mkdtemp(join(tmpdir(), "vera-coord-scale-"));
        let contextLimit: number | undefined = GLOBAL;
        const registry = makeRegistry({
            contextLimit: () => contextLimit,
            coordinatorContextLimit: () => 50_000,
            configuredOverrides: () => ({ contextLimit }),
        });
        try {
            let pushes = 0;
            for (let i = 0; i < count; i += 1) {
                await registry.create({
                    id: `s${i}`,
                    workspace: root,
                    sessionPath: join(root, `s${i}.jsonl`),
                });
                const entry = registry.agents.get(`s${i}`)!;
                (entry as unknown as { worker: { pushState(state: unknown): void } }).worker = {
                    pushState: () => {
                        pushes += 1;
                    },
                };
            }
            // The first push records every session's key and is not measured.
            registry.applyConfigChange(config);
            pushes = 0;

            let round = 0;
            const allChange = measure(() => {
                round += 1;
                contextLimit = GLOBAL + round;
                registry.applyConfigChange(config);
                expect(pushes).toBe(count);
                pushes = 0;
            });
            const noneChange = measure(() => {
                registry.applyConfigChange(config);
                expect(pushes).toBe(0);
            });
            let approvalMode: "auto" | "ask" = "auto";
            const unrelatedChange = measure(() => {
                approvalMode = approvalMode === "auto" ? "ask" : "auto";
                registry.applyConfigChange({ ...config, approval_mode: approvalMode });
                expect(pushes).toBe(0);
            });

            console.log(
                `pushed state ${count}: all ${allChange.toFixed(1)} ms, ` +
                `none ${noneChange.toFixed(1)} ms, unrelated ${unrelatedChange.toFixed(1)} ms`,
            );
            if (count === 1_000) expect(allChange).toBeLessThan(50);
        } finally {
            await registry.close();
            await rm(root, { recursive: true, force: true });
        }
    }
});

test("@core a bad coordinator context key warns and the default is used", () => {
    for (const value of ["bogus", "max", 0, -5, 2.5]) {
        const result = effectiveVeraConfigValue("/home/config.json", {
            ...GOOD,
            projects: { coordinator_context_limit: value },
        });
        expect(result.setupRequired).toBe(false);
        expect(result.config.projects?.coordinator_context_limit).toBeUndefined();
        expect(result.diagnostics).toEqual([{
            field: "projects.coordinator_context_limit",
            reason: "invalid_setting",
            detail: expect.stringMatching(/^expected /),
        }]);
    }
});

test("@core a valid coordinator context key is kept and an unset one leaves the default", () => {
    const valid = effectiveVeraConfigValue("/home/config.json", {
        ...GOOD,
        projects: { coordinator_context_limit: 50_000 },
    });
    expect(valid.diagnostics).toEqual([]);
    expect(valid.config.projects?.coordinator_context_limit).toBe(50_000);

    const unset = effectiveVeraConfigValue("/home/config.json", GOOD);
    expect(unset.diagnostics).toEqual([]);
    expect(unset.config.projects?.coordinator_context_limit).toBeUndefined();
});
