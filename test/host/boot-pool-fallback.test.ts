import { expect } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { socketAndLoopbackTest } from "../support/socket-probe.ts";
import { sourceTestHome } from "../support/source-test-home.mjs";
import { recoverHome } from "../../clients/host/launch.ts";
import { cliHostRequester } from "../../src/host/requester.ts";
import { bootResidentHost } from "../../src/host/boot.ts";
import type { HostLockRecord } from "../../src/host/lockfile.ts";
import { requestHostIdentity } from "../../src/host/protocol.ts";
import { RELEASE_SESSION_WORKER_NAME } from "../../src/release/layout.ts";
import { VERA_CONFIG_SCHEMA_VERSION } from "../../src/config.ts";
import { createAgentThroughHost } from "../../src/host/agent-start-client.ts";
import { attachAgent, type AttachedAgentClient } from "../../src/host/attached-client.ts";
import { defaultSessionDirectory, SessionStore } from "../../src/store/session-store.ts";

interface ProcessRecord {
    readonly pid: number;
    readonly build_id: string;
    readonly host_pid?: number;
}

function alive(pid: number): boolean {
    const state = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim();
    return state.length > 0 && !state.startsWith("Z");
}

function verified(pid: number, home: string, role: string): boolean {
    const output = spawnSync("ps", ["eww", "-p", String(pid)], { encoding: "utf8" }).stdout;
    return output.includes(`VERA_HOME=${home}`) && output.includes(role);
}

async function waitFor(check: () => boolean | Promise<boolean>, label: string): Promise<void> {
    const deadline = performance.now() + 20_000;
    while (!await check()) {
        if (performance.now() >= deadline) throw new Error(`Timed out waiting for ${label}`);
        await Bun.sleep(25);
    }
}

socketAndLoopbackTest("@core cold boot recovers optional config in a process worker", async () => {
    const root = mkdtempSync(join(tmpdir(), "boot-config-"));
    const home = join(root, "h");
    const configPath = join(home, "config.json");
    const hostRecord = join(home, "runtime", "host.json");
    const workerDirectory = join(home, "runtime", "workers");
    const blockedPath = join(root, "blocked.txt");
    const writtenPath = join(root, "written.txt");
    const secret = "private-invalid-setting";
    const workers = new Set<number>();
    let requests = 0;
    let client: AttachedAgentClient | undefined;
    let terminalClient: ReturnType<typeof Bun.spawn> | undefined;
    const stub = Bun.serve({
        hostname: "127.0.0.1", port: 0,
        async fetch(request) {
            if (!new URL(request.url).pathname.endsWith("/chat/completions")) return new Response("not found", { status: 404 });
            const titling = (await request.clone().text()).includes("Write a title for this conversation");
            if (!titling) requests += 1;
            const call = !titling && requests === 1;
            const delta = call ? {
                role: "assistant", tool_calls: [
                    { index: 0, id: "blocked", type: "function", function: { name: "bash", arguments: JSON.stringify({ command: `echo bad > ${blockedPath}` }) } },
                    { index: 1, id: "allowed", type: "function", function: { name: "write", arguments: JSON.stringify({ path: writtenPath, content: "worker used valid rule\n" }) } },
                ],
            } : { role: "assistant", content: "done" };
            const chunk = { id: "stub", object: "chat.completion.chunk", model: "stub-model",
                choices: [{ index: 0, delta, finish_reason: call ? "tool_calls" : "stop" }] };
            return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
        },
    });
    const read = (path: string): ProcessRecord | undefined => {
        try { return JSON.parse(readFileSync(path, "utf8")) as ProcessRecord; } catch { return undefined; }
    };
    try {
        mkdirSync(home);
        const original = `${JSON.stringify({
            schema_version: VERA_CONFIG_SCHEMA_VERSION, provider: "stub", model: "stub-model", approval_mode: "auto",
            curated_models_url: "", host: { workers: 1 },
            providers: { stub: { protocol: "openai-chat", base_url: `http://127.0.0.1:${stub.port}/v1`, credential: "none" } },
            context_limit: secret, cut_short_max_age_days: -1,
            extensions: [{ path: join(root, "disabled"), enabled: false }, { path: secret }],
            permission_rules: [
                { name: "broken-shell-rule", when: { tool: "bash" }, then: secret },
                { name: "allow-write", when: { tool: "write" }, then: "allow" },
            ],
        }, null, 2)}\n`;
        writeFileSync(configPath, original);
        expect(existsSync(join(home, "runtime"))).toBe(false);
        const env = { ...process.env, HOME: sourceTestHome(root), VERA_HOME: home, VERA_DEV_INSTANCE: "dropwork dev", TMPDIR: root };
        const boot = Bun.spawn([process.execPath, "clients/cli/main.ts", "boot", "--json"], {
            cwd: process.cwd(), env, stdout: "pipe", stderr: "pipe", stdin: "ignore",
        });
        const [output, errors, code] = await Promise.all([new Response(boot.stdout).text(), new Response(boot.stderr).text(), boot.exited]);
        expect({ code, errors }).toEqual({ code: 0, errors: "" });
        const events = output.trim().split("\n").map((line) => JSON.parse(line) as { type: string; label?: string; status?: string; detail?: string });
        const warnings = events.filter((event) => event.type === "check" && event.label === "Config");
        expect(warnings).toHaveLength(4);
        expect(warnings.every((event) => event.status === "warn")).toBe(true);
        for (const field of ["context_limit", "cut_short_max_age_days", "extensions[1]", "permission_rules[0]"]) expect(JSON.stringify(warnings)).toContain(field);
        expect(output).not.toContain(secret);
        expect(events.some((event) => event.type === "ready")).toBe(true);
        let terminalOutput = "";
        terminalClient = Bun.spawn([process.execPath, "clients/cli/main.ts"], {
            cwd: process.cwd(), env,
            terminal: {
                cols: 120, rows: 40,
                data(_terminal, chunk) { terminalOutput += new TextDecoder().decode(chunk); },
            },
        });
        const tui = terminalClient;
        await waitFor(() => {
            if (tui.exitCode !== null) throw new Error(`Terminal exited before Home: ${terminalOutput.replaceAll(secret, "<redacted>")}`);
            return terminalOutput.includes("Message Vera") || terminalOutput.includes("or just start typing")
                || terminalOutput.includes("Vera has no provider yet");
        }, "terminal Home or composer");
        expect(terminalOutput).toContain("context_limit");
        expect(terminalOutput).not.toContain(secret);
        if (!terminalOutput.includes("Message Vera")) {
            if (terminalOutput.includes("Vera has no provider yet")) tui.terminal?.write("\x1b[B");
            tui.terminal?.write("\r");
            await waitFor(() => {
                if (tui.exitCode !== null) throw new Error("Terminal exited before opening the composer");
                return terminalOutput.includes("Message Vera");
            }, "terminal composer");
        }
        tui.terminal?.write("terminal recovery check");
        await waitFor(() => terminalOutput.includes("terminal recovery check"), "terminal composer");
        for (let count = 0; count < 3 && tui.exitCode === null; count += 1) {
            tui.terminal?.write("\x03");
            await Bun.sleep(150);
        }
        await waitFor(() => tui.exitCode !== null, "terminal exit");
        expect(await tui.exited).toBe(0);
        tui.terminal?.close();
        terminalClient = undefined;
        const host = read(hostRecord);
        expect(host?.pid).toBeDefined();
        const agent = await createAgentThroughHost(join(home, "runtime", "host.sock"), root);
        expect(agent.location?.worker_id).toBe("w0");
        const worker = read(join(workerDirectory, "w0.json"));
        expect(worker?.pid).toBeDefined();
        expect(worker?.pid).not.toBe(host?.pid);
        if (worker !== undefined) workers.add(worker.pid);
        client = await attachAgent({ socketPath: agent.location!.socket_path, agentId: agent.id });
        await client.send({ type: "prompt", content: "exercise the two tools" });
        while ((await client.receive(AbortSignal.timeout(15_000))).type !== "turn_finished") {}
        expect(requests).toBe(2);
        expect(existsSync(blockedPath)).toBe(false);
        expect(readFileSync(writtenPath, "utf8")).toBe("worker used valid rule\n");
        const results = (await SessionStore.open(join(defaultSessionDirectory(home), `${agent.id}.jsonl`))).messages()
            .filter((message) => message.role === "tool_result");
        expect(results.some((message) => message.toolCallId === "blocked" && message.isError)).toBe(true);
        expect(results.some((message) => message.toolCallId === "allowed" && !message.isError)).toBe(true);
        expect(readFileSync(configPath, "utf8")).toBe(original);
        expect(readdirSync(home).filter((name) => name.startsWith("config.json.backup"))).toEqual([]);
    } finally {
        client?.close();
        if (terminalClient !== undefined) {
            if (terminalClient.exitCode === null) terminalClient.kill();
            await terminalClient.exited;
            terminalClient.terminal?.close();
        }
        const host = read(hostRecord);
        if (existsSync(workerDirectory)) {
            for (const name of readdirSync(workerDirectory)) {
                const worker = read(join(workerDirectory, name));
                if (worker !== undefined) workers.add(worker.pid);
            }
        }
        if (host !== undefined && alive(host.pid) && verified(host.pid, home, "vera-host")) process.kill(host.pid, "SIGTERM");
        for (const pid of workers) if (alive(pid) && verified(pid, home, "session-worker")) process.kill(pid, "SIGTERM");
        if (host !== undefined) await waitFor(() => !alive(host.pid), "host exit");
        for (const pid of workers) await waitFor(() => !alive(pid), `worker ${pid} exit`);
        stub.stop(true);
        rmSync(root, { recursive: true, force: true });
    }
}, 45_000);

socketAndLoopbackTest("@core boot adopts a waiting source-wrapper session worker", async () => {
    const root = mkdtempSync(join(tmpdir(), "boot-wrapper-"));
    const home = join(root, "h");
    const wrapper = join(root, RELEASE_SESSION_WORKER_NAME);
    const workerEntry = join(process.cwd(), "clients/host/session-worker.ts");
    const hostFixture = join(process.cwd(), "test/host/fixtures/wrapper-adoption-host.ts");
    const hostEntry = join(process.cwd(), "clients/host/main.ts");
    mkdirSync(home);
    writeFileSync(join(home, "config.json"), JSON.stringify({
        schema_version: 1, provider: "stub", model: "stub-model", approval_mode: "auto", curated_models_url: "",
        providers: { stub: { protocol: "openai-chat", base_url: "http://127.0.0.1:9/v1", credential: "none" } },
        host: { workers: 1 },
    }));
    writeFileSync(wrapper, `#!/bin/bash\nexec -a ${RELEASE_SESSION_WORKER_NAME} "$VERA_TEST_BUN" "$VERA_TEST_WORKER_ENTRY" "$@"\n`, { mode: 0o755 });
    const env = {
        ...process.env, HOME: sourceTestHome(root), VERA_HOME: home, VERA_DEV_INSTANCE: "dropwork dev", TMPDIR: root,
        VERA_TEST_SESSION_WRAPPER: wrapper, VERA_TEST_BUN: process.execPath, VERA_TEST_WORKER_ENTRY: workerEntry,
    };
    const child = spawn(process.execPath, [hostFixture, "1", "30000"], {
        cwd: process.cwd(), env, argv0: "vera-host", stdio: "ignore",
    });
    const workers = new Set<number>();
    const workerRecord = join(home, "runtime", "workers", "w0.json");
    const hostRecord = join(home, "runtime", "host.json");
    const read = (path: string): ProcessRecord | undefined => {
        try { return JSON.parse(readFileSync(path, "utf8")) as ProcessRecord; } catch { return undefined; }
    };
    let newHost: number | undefined;
    try {
        await waitFor(() => existsSync(join(home, "ready.json")) && read(workerRecord)?.pid !== undefined, "initial pool");
        const initial = read(workerRecord)!;
        workers.add(initial.pid);
        expect(initial.build_id).toBe("dev");
        const command = spawnSync("ps", ["-ww", "-p", String(initial.pid), "-o", "command="], { encoding: "utf8" }).stdout.trim();
        expect(command.startsWith(`${RELEASE_SESSION_WORKER_NAME} ${workerEntry} `)).toBe(true);
        if (child.pid === undefined || !verified(child.pid, home, hostFixture)) throw new Error("Could not verify test host");
        child.kill("SIGKILL");
        await waitFor(() => !alive(child.pid!), "old host exit");
        expect(alive(initial.pid)).toBe(true);

        const boot = Bun.spawn([process.execPath, "clients/cli/main.ts", "boot", "--json"], {
            cwd: process.cwd(), env, stdout: "pipe", stderr: "pipe", stdin: "ignore",
        });
        const [output, errors, code] = await Promise.all([new Response(boot.stdout).text(), new Response(boot.stderr).text(), boot.exited]);
        expect({ code, errors }).toEqual({ code: 0, errors: "" });
        expect(output).toContain("Adopted by the new host");
        newHost = read(hostRecord)?.pid;
        expect(newHost).toBeDefined();
        expect(newHost).not.toBe(child.pid);
        await waitFor(() => read(workerRecord)?.host_pid === newHost, "adopted worker");
        expect(read(workerRecord)?.pid).toBe(initial.pid);
        expect(alive(initial.pid)).toBe(true);
    } finally {
        const currentHost = newHost ?? read(hostRecord)?.pid;
        if (currentHost !== undefined && alive(currentHost) && verified(currentHost, home, hostEntry)) process.kill(currentHost, "SIGTERM");
        if (child.pid !== undefined && alive(child.pid) && verified(child.pid, home, hostFixture)) child.kill("SIGTERM");
        const currentWorker = read(workerRecord);
        if (currentWorker !== undefined) workers.add(currentWorker.pid);
        for (const pid of workers) {
            if (alive(pid) && verified(pid, home, workerEntry)) process.kill(pid, "SIGTERM");
        }
        if (currentHost !== undefined) await waitFor(() => !alive(currentHost), "new host exit");
        if (child.pid !== undefined) await waitFor(() => !alive(child.pid!), "old host exit");
        for (const pid of workers) await waitFor(() => !alive(pid), `worker ${pid} exit`);
        rmSync(root, { recursive: true, force: true });
    }
}, 45_000);

socketAndLoopbackTest("startup resets a worker whose identity differs from its record", async () => {
    const root = mkdtempSync(join(tmpdir(), "boot-pool-"));
    const home = join(root, "h");
    const env = { ...process.env, HOME: sourceTestHome(root), VERA_HOME: home, VERA_DEV_INSTANCE: "dropwork dev", TMPDIR: root };
    mkdirSync(home);
    writeFileSync(join(home, "config.json"), JSON.stringify({
        schema_version: 1, provider: "stub", model: "stub-model", approval_mode: "auto", curated_models_url: "",
        providers: { stub: { protocol: "openai-chat", base_url: "http://127.0.0.1:9/v1", credential: "none" } },
    }));
    const child = spawn(process.execPath, ["clients/host/main.ts"], { cwd: process.cwd(), env, argv0: "vera-host", stdio: "ignore" });
    const workers = new Set<number>();
    const workerRecord = join(home, "runtime", "workers", "w0.json");
    const hostRecord = join(home, "runtime", "host.json");
    const read = (path: string): ProcessRecord | undefined => {
        try { return JSON.parse(readFileSync(path, "utf8")) as ProcessRecord; } catch { return undefined; }
    };
    let newHost: number | undefined;
    try {
        await waitFor(() => read(workerRecord)?.pid !== undefined && read(hostRecord)?.pid === child.pid, "initial pool");
        const initial = read(workerRecord)!;
        expect(initial.build_id).toBe("dev");
        workers.add(initial.pid);
        if (child.pid === undefined || !verified(child.pid, home, "vera-host")) throw new Error("Could not verify test host");
        child.kill("SIGKILL");
        await waitFor(() => !alive(child.pid!), "old host exit");
        writeFileSync(workerRecord, JSON.stringify({ ...initial, build_id: "incompatible-build" }));
        const boot = Bun.spawn([process.execPath, "clients/cli/main.ts", "boot", "--json"], {
            cwd: process.cwd(), env, stdout: "pipe", stderr: "pipe", stdin: "ignore",
        });
        const [output, errors, code] = await Promise.all([new Response(boot.stdout).text(), new Response(boot.stderr).text(), boot.exited]);
        expect({ code, errors }).toEqual({ code: 0, errors: "" });
        expect(output).toContain('"label":"Recovery"');
        newHost = read(hostRecord)?.pid;
        await waitFor(() => {
            const record = read(workerRecord);
            return record !== undefined && record.pid !== initial.pid;
        }, "replacement worker");
        const replacement = read(workerRecord)!;
        expect(replacement.build_id).toBe("dev");
        expect(read(hostRecord)?.build_id).toBe("dev");
        workers.add(replacement.pid);
        expect(alive(initial.pid)).toBe(false);
        expect(newHost).toBeDefined();
        expect(newHost).not.toBe(child.pid);
    } finally {
        const currentHost = newHost ?? read(hostRecord)?.pid;
        if (currentHost !== undefined && alive(currentHost) && verified(currentHost, home, "vera-host")) process.kill(currentHost, "SIGTERM");
        if (child.pid !== undefined && alive(child.pid) && verified(child.pid, home, "vera-host")) child.kill("SIGTERM");
        const directory = join(home, "runtime", "workers");
        if (existsSync(directory)) {
            for (const name of readdirSync(directory)) {
                const record = read(join(directory, name));
                if (record !== undefined) workers.add(record.pid);
            }
        }
        for (const pid of workers) {
            if (alive(pid) && verified(pid, home, "session-worker")) process.kill(pid, "SIGTERM");
        }
        if (currentHost !== undefined) await waitFor(() => !alive(currentHost), "new host exit");
        if (child.pid !== undefined) await waitFor(() => !alive(child.pid!), "old host exit");
        for (const pid of workers) await waitFor(() => !alive(pid), `worker ${pid} exit`);
        rmSync(root, { recursive: true, force: true });
    }
}, 45_000);

socketAndLoopbackTest("a host started before a simulated adoption timeout exits cleanly before a fresh start", async () => {
    const root = mkdtempSync(join(tmpdir(), "boot-retry-"));
    const home = join(root, "h");
    mkdirSync(home);
    writeFileSync(join(home, "config.json"), JSON.stringify({
        schema_version: 1, provider: "stub", model: "stub-model", approval_mode: "auto", curated_models_url: "",
        providers: { stub: { protocol: "openai-chat", base_url: "http://127.0.0.1:9/v1", credential: "none" } },
    }));
    const env = { ...process.env, HOME: sourceTestHome(root), VERA_HOME: home, VERA_DEV_INSTANCE: "dropwork dev", TMPDIR: root };
    const oldHome = process.env.VERA_HOME;
    process.env.VERA_HOME = home;
    const children: ReturnType<typeof spawn>[] = [];
    const hostRecord = join(home, "runtime", "host.json");
    const startHost = async (): Promise<HostLockRecord> => {
        const child = spawn(process.execPath, ["clients/host/main.ts", "--single-process"], {
            cwd: process.cwd(), env, argv0: "vera-host", stdio: "ignore",
        });
        children.push(child);
        let record: HostLockRecord | undefined;
        await waitFor(async () => {
            try { record = JSON.parse(readFileSync(hostRecord, "utf8")) as HostLockRecord; } catch { return false; }
            if (record.pid !== child.pid) return false;
            return (await requestHostIdentity(record.socket_path))?.pid === child.pid;
        }, "host publication");
        return record!;
    };
    let attemptedPid: number | undefined;
    let replacementPid: number | undefined;
    const checks: { readonly label: string; readonly status: string; readonly detail?: string }[] = [];
    try {
        const host = await bootResidentHost({
            full: true,
            hostAnswer: () => requestHostIdentity(join(home, "runtime", "host.sock")),
            inspect: async () => ({ home, hostAnswers: false, lock: "stale", orphans: 1, unproven: 0, bootLoop: false }),
            adopt: async () => {
                attemptedPid = (await startHost()).pid;
                throw new Error("Session processes could not be adopted");
            },
            recover: async () => {
                const result = await recoverHome(cliHostRequester("startup"));
                expect(result.ok).toBe(true);
                expect(attemptedPid).toBeDefined();
                expect(alive(attemptedPid!)).toBe(false);
                await waitFor(() => children[0]!.exitCode !== null || children[0]!.signalCode !== null, "first host exit status");
                expect(children[0]!.exitCode).toBe(0);
                expect(children[0]!.signalCode).toBeNull();
                return result;
            },
            start: async () => {
                expect(attemptedPid).toBeDefined();
                expect(alive(attemptedPid!)).toBe(false);
                const replacement = await startHost();
                replacementPid = replacement.pid;
                return replacement;
            },
            rollback: async () => undefined,
            clearBootFailures: () => {},
            confirm: async () => true,
            render: (result) => { checks.push(...result); },
        });
        expect(replacementPid).toBe(host.pid);
        expect(host.pid).not.toBe(attemptedPid);
        expect(alive(host.pid)).toBe(true);
        expect(checks).toContainEqual({
            label: "Session processes", status: "warn", detail: "Session processes could not be adopted",
        });
    } finally {
        for (const child of children) {
            if (child.pid !== undefined && alive(child.pid) && verified(child.pid, home, "vera-host")) child.kill("SIGTERM");
        }
        for (const child of children) {
            if (child.pid !== undefined) await waitFor(() => !alive(child.pid!), "test host exit");
        }
        if (oldHome === undefined) delete process.env.VERA_HOME;
        else process.env.VERA_HOME = oldHome;
        rmSync(root, { recursive: true, force: true });
    }
}, 60_000);
