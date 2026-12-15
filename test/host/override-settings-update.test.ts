import { expect } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { LoopState } from "../../src/engine/host-protocol.ts";
import { DEFAULT_COORDINATOR_CONTEXT_LIMIT } from "../../src/config.ts";
import { startResidentHost } from "../../src/host/runtime.ts";
import { sessionContextArgs } from "../../src/host/agent-registry/settings.ts";
import { readModelSettingsThroughHost, updateOverridesThroughHost } from "../../src/host/model-settings-client.ts";
import { writeProviderCatalogSnapshot } from "../../src/model/catalog-cache.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";
import { socketTest } from "../support/socket-probe.ts";

interface Row {
    readonly key: string;
    readonly value?: number | string;
    readonly source: string;
}

function contextLimitRow(settings: unknown): Row | undefined {
    const overrides = (settings as { overrides?: { rows: readonly Row[] } } | undefined)?.overrides;
    return overrides?.rows.find((row) => row.key === "contextLimit");
}

socketTest(
    "@core a sessionless override update writes and clears the global context limit",
    async () => {
        const root = await mkdtemp(join(tmpdir(), "vera-dev-ctxlimit-"));
        const home = join(root, "home");
        await mkdir(home, { recursive: true });
        const config = {
            schema_version: 1 as const,
            provider: "openrouter" as const,
            model: "faux/test",
            approval_mode: "auto" as const,
        };
        await writeFile(join(home, "config.json"), JSON.stringify(config));
        const previousHome = process.env.VERA_HOME;
        process.env.VERA_HOME = home;
        const socketPath = join(root, "host.sock");
        const host = await startResidentHost({
            home,
            config,
            createAdapter: () => new FauxAdapter([]),
            socketPath,
            lockPath: join(root, "host.json"),
            sessionDirectory: join(root, "sessions"),
        });
        const stored = async (): Promise<Record<string, unknown>> =>
            JSON.parse(await readFile(join(home, "config.json"), "utf8")) as Record<string, unknown>;
        try {
            const saved = await updateOverridesThroughHost(socketPath, { contextLimit: 65_536 });
            expect(contextLimitRow(saved)).toMatchObject({ value: 65_536, source: "configured" });
            expect((await stored()).context_limit).toBe(65_536);

            const cleared = await updateOverridesThroughHost(socketPath, { contextLimit: null });
            expect(contextLimitRow(cleared)?.source).toBe("default");
            expect("context_limit" in await stored()).toBe(false);

            await updateOverridesThroughHost(socketPath, { contextLimit: 131_072 });
            await updateOverridesThroughHost(socketPath, null);
            expect("context_limit" in await stored()).toBe(false);
        } finally {
            await host.close();
            process.env.VERA_HOME = previousHome ?? process.env.VERA_TEST_HOME!;
            await rm(root, { recursive: true, force: true });
        }
    },
);

socketTest(
    "@core a config change applies live limits and keeps per-session overrides",
    async () => {
        const root = await mkdtemp(join(tmpdir(), "vera-dev-live-config-"));
        const home = join(root, "home");
        await mkdir(home, { recursive: true });
        const config = {
            schema_version: 1 as const,
            provider: "openrouter" as const,
            model: "faux/test",
            approval_mode: "auto" as const,
        };
        await writeFile(join(home, "config.json"), JSON.stringify(config));
        const previousHome = process.env.VERA_HOME;
        process.env.VERA_HOME = home;
        writeProviderCatalogSnapshot({
            schema_version: 2,
            provider: "openrouter",
            fetched_at: new Date().toISOString(),
            models: [
                {
                    id: "vera-test/plain-levels",
                    label: "Plain levels",
                    levels: [{ id: "low", label: "Low" }, { id: "high", label: "High" }],
                },
                {
                    id: "vera-test/coordinator-levels",
                    label: "Coordinator levels",
                    levels: [
                        { id: "low", label: "Low" },
                        { id: "high", label: "High" },
                        { id: "max", label: "Max" },
                    ],
                },
            ],
        });
        const socketPath = join(root, "host.sock");
        const host = await startResidentHost({
            home,
            config,
            createAdapter: () => new FauxAdapter([]),
            socketPath,
            lockPath: join(root, "host.json"),
            sessionDirectory: join(root, "sessions"),
        });
        try {
            const plain = await host.registry.create({
                workspace: root,
                sessionPath: join(root, "sessions", "plain.jsonl"),
            });
            const coordinator = await host.registry.create({
                workspace: root,
                sessionPath: join(root, "sessions", "coordinator.jsonl"),
                projectRole: "coordinator",
            });
            const pushes = new Map<string, LoopState[]>();
            for (const agent of [plain, coordinator]) {
                pushes.set(agent.id, []);
                const entry = host.registry.agents.get(agent.id)!;
                (entry as unknown as { worker: { pushState(state: LoopState): void } }).worker = {
                    pushState: (state) => pushes.get(agent.id)!.push(state),
                };
            }

            const plainSettings = await host.registry.applySessionModelSettings(plain.id, {
                provider: "openrouter",
                model: "vera-test/plain-levels",
                reasoningEffort: "high",
            });
            expect(plainSettings?.settings).toMatchObject({
                provider: "openrouter",
                model: "vera-test/plain-levels",
                reasoningEffort: "high",
            });
            expect(await host.registry.applySessionPermissionMode(plain.id, "ask")).toBe("ask");
            const coordinatorSettings = await host.registry.applySessionModelSettings(coordinator.id, {
                provider: "openrouter",
                model: "vera-test/coordinator-levels",
                reasoningEffort: "max",
            });
            expect(coordinatorSettings?.settings).toMatchObject({
                model: "vera-test/coordinator-levels",
                reasoningEffort: "max",
            });

            await writeFile(join(home, "config.json"), JSON.stringify({
                ...config,
                context_limit: 90_000,
                projects: { coordinator_context_limit: 150_000 },
            }));
            await updateOverridesThroughHost(socketPath, { contextLimit: 90_000 });

            const plainPushes = pushes.get(plain.id)!;
            const coordinatorPushes = pushes.get(coordinator.id)!;
            expect(plainPushes).toHaveLength(1);
            expect(coordinatorPushes).toHaveLength(1);
            const plainState = plainPushes[0]!;
            const coordinatorState = coordinatorPushes[0]!;
            expect(plainState.modelSettings).toMatchObject({
                provider: "openrouter",
                model: "vera-test/plain-levels",
                reasoningEffort: "high",
                contextLimit: 90_000,
            });
            expect(plainState.subagentWindowSettings).toBeUndefined();
            expect(plainState.approvalMode).toBe("ask");
            expect(coordinatorState.modelSettings).toMatchObject({
                model: "vera-test/coordinator-levels",
                reasoningEffort: "max",
                contextLimit: 150_000,
            });
            expect(coordinatorState.subagentWindowSettings?.contextLimit).toBe(90_000);
            expect(coordinatorState.approvalMode).toBe("auto");

            const plainEntry = host.registry.agents.get(plain.id)!;
            const coordinatorEntry = host.registry.agents.get(coordinator.id)!;
            expect(plainEntry.modelSettings).toMatchObject({
                model: "vera-test/plain-levels",
                reasoningEffort: "high",
            });
            expect(plainEntry.approvalMode).toBe("ask");
            expect(coordinatorEntry.modelSettings).toMatchObject({
                model: "vera-test/coordinator-levels",
                reasoningEffort: "max",
            });
            expect(sessionContextArgs(host.registry, plainEntry).contextLimit).toBe(90_000);
            expect(sessionContextArgs(host.registry, coordinatorEntry).contextLimit).toBe(150_000);
        } finally {
            await host.close();
            process.env.VERA_HOME = previousHome ?? process.env.VERA_TEST_HOME!;
            await rm(root, { recursive: true, force: true });
        }
    },
);

socketTest(
    "@core a coordinator session's Context row writes only the coordinator key",
    async () => {
        const root = await mkdtemp(join(tmpdir(), "vera-dev-coordinator-row-"));
        const home = join(root, "home");
        await mkdir(home, { recursive: true });
        const config = {
            schema_version: 1 as const,
            provider: "openrouter" as const,
            model: "faux/test",
            approval_mode: "auto" as const,
            context_limit: 90_000,
        };
        await writeFile(join(home, "config.json"), JSON.stringify(config));
        const previousHome = process.env.VERA_HOME;
        process.env.VERA_HOME = home;
        const socketPath = join(root, "host.sock");
        const host = await startResidentHost({
            home,
            config,
            createAdapter: () => new FauxAdapter([]),
            socketPath,
            lockPath: join(root, "host.json"),
            sessionDirectory: join(root, "sessions"),
        });
        const stored = async (): Promise<Record<string, unknown>> =>
            JSON.parse(await readFile(join(home, "config.json"), "utf8")) as Record<string, unknown>;
        try {
            const plain = await host.registry.create({
                workspace: root,
                sessionPath: join(root, "sessions", "plain.jsonl"),
            });
            const coordinator = await host.registry.create({
                workspace: root,
                sessionPath: join(root, "sessions", "coordinator.jsonl"),
                projectRole: "coordinator",
            });
            const sessionLimit = (id: string): number =>
                sessionContextArgs(host.registry, host.registry.agents.get(id)!).contextLimit!;
            expect(sessionLimit(plain.id)).toBe(90_000);
            expect(sessionLimit(coordinator.id)).toBe(DEFAULT_COORDINATOR_CONTEXT_LIMIT);

            const coordinatorSettings = await host.registry.applyModelSettings(coordinator.id, {
                contextLimit: 150_000,
            });
            expect(coordinatorSettings?.contextLimit).toBe(150_000);
            expect(await stored()).toMatchObject({
                context_limit: 90_000,
                projects: { coordinator_context_limit: 150_000 },
            });
            expect(sessionLimit(coordinator.id)).toBe(150_000);
            expect(sessionLimit(plain.id)).toBe(90_000);

            const plainSettings = await host.registry.applyModelSettings(plain.id, {
                contextLimit: 120_000,
            });
            expect(plainSettings?.contextLimit).toBe(120_000);
            expect((await stored()).context_limit).toBe(120_000);
            expect((await stored()).projects).toEqual({ coordinator_context_limit: 150_000 });
            expect(sessionLimit(coordinator.id)).toBe(150_000);
            expect(sessionLimit(plain.id)).toBe(120_000);

            await host.registry.applyModelSettings(coordinator.id, { contextLimit: null });
            expect((await stored()).context_limit).toBe(120_000);
            expect(((await stored()).projects as Record<string, unknown> | undefined)
                ?.coordinator_context_limit).toBeUndefined();
            expect(sessionLimit(coordinator.id)).toBe(DEFAULT_COORDINATOR_CONTEXT_LIMIT);
            expect(sessionLimit(plain.id)).toBe(120_000);

            const before = await readFile(join(home, "config.json"), "utf8");
            await expect(host.registry.applyModelSettings(coordinator.id, { contextLimit: 0 }))
                .rejects.toThrow();
            expect(await readFile(join(home, "config.json"), "utf8")).toBe(before);
            expect(sessionLimit(coordinator.id)).toBe(DEFAULT_COORDINATOR_CONTEXT_LIMIT);
        } finally {
            await host.close();
            process.env.VERA_HOME = previousHome ?? process.env.VERA_TEST_HOME!;
            await rm(root, { recursive: true, force: true });
        }
    },
);

socketTest(
    "@core the Context row follows the session's role over the wire",
    async () => {
        const root = await mkdtemp(join(tmpdir(), "vera-dev-context-row-role-"));
        const home = join(root, "home");
        await mkdir(home, { recursive: true });
        const config = {
            schema_version: 1 as const,
            provider: "openrouter" as const,
            model: "faux/test",
            approval_mode: "auto" as const,
            context_limit: 90_000,
            projects: { coordinator_context_limit: 150_000 },
        };
        await writeFile(join(home, "config.json"), JSON.stringify(config));
        const previousHome = process.env.VERA_HOME;
        process.env.VERA_HOME = home;
        const socketPath = join(root, "host.sock");
        const host = await startResidentHost({
            home,
            config,
            createAdapter: () => new FauxAdapter([]),
            socketPath,
            lockPath: join(root, "host.json"),
            sessionDirectory: join(root, "sessions"),
        });
        const stored = async (): Promise<Record<string, unknown>> =>
            JSON.parse(await readFile(join(home, "config.json"), "utf8")) as Record<string, unknown>;
        try {
            const coordinator = await host.registry.create({
                workspace: root,
                sessionPath: join(root, "sessions", "coordinator.jsonl"),
                projectRole: "coordinator",
            });
            const plain = await host.registry.create({
                workspace: root,
                sessionPath: join(root, "sessions", "plain.jsonl"),
            });

            const coordinatorRead = await readModelSettingsThroughHost(socketPath, undefined, coordinator.id);
            expect(coordinatorRead?.contextScope).toBe("coordinator");
            expect(contextLimitRow(coordinatorRead)).toMatchObject({ value: 150_000, source: "configured" });

            const written = await updateOverridesThroughHost(
                socketPath,
                { contextLimit: 200_000 },
                undefined,
                coordinator.id,
            );
            expect(written?.contextScope).toBe("coordinator");
            expect(contextLimitRow(written)).toMatchObject({ value: 200_000, source: "configured" });
            expect(await stored()).toMatchObject({
                context_limit: 90_000,
                projects: { coordinator_context_limit: 200_000 },
            });

            const plainRead = await readModelSettingsThroughHost(socketPath, undefined, plain.id);
            expect(plainRead?.contextScope).toBe("global");
            expect(contextLimitRow(plainRead)).toMatchObject({ value: 90_000, source: "configured" });
        } finally {
            await host.close();
            process.env.VERA_HOME = previousHome ?? process.env.VERA_TEST_HOME!;
            await rm(root, { recursive: true, force: true });
        }
    },
);
