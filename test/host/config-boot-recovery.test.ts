import { expect } from "bun:test";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { BootSession } from "../../clients/desktop/src/boot.ts";
import type { DesktopEvent } from "../../clients/ui/src/protocol/bridge.ts";
import { bannerFor, INITIAL_STATE, reduceConnection, type UiState } from "../../clients/ui/src/state/connection.ts";
import { VERA_CONFIG_SCHEMA_VERSION } from "../../src/config.ts";
import { loadEffectiveVeraConfig } from "../../src/config/effective.ts";
import { attachAgent } from "../../src/host/attached-client.ts";
import { startResidentHost } from "../../src/host/runtime.ts";
import { emptyUsage, type AssistantMessage, type ToolCallContent } from "../../src/model/types.ts";
import { defaultSessionDirectory, SessionStore } from "../../src/store/session-store.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";
import { seedTestRelease } from "../support/seed-test-release.ts";
import { socketTest } from "../support/socket-probe.ts";

const cli = fileURLToPath(new URL("../../clients/cli/main.ts", import.meta.url));

socketTest("@core isolated host recovers optional config across session and warning surfaces", async () => {
    const root = mkdtempSync(join(tmpdir(), "vcbr-"));
    const home = join(root, "h");
    const configPath = join(home, "config.json");
    const inputPath = join(root, "kept.txt");
    const blockedPath = join(root, "blocked.txt");
    const secret = "private-invalid-setting";
    const previous = {
        HOME: process.env.HOME,
        VERA_HOME: process.env.VERA_HOME,
        VERA_DESKTOP_DEV_CLI: process.env.VERA_DESKTOP_DEV_CLI,
        VERA_DESKTOP_BUN: process.env.VERA_DESKTOP_BUN,
    };
    let host: Awaited<ReturnType<typeof startResidentHost>> | undefined;
    let client: Awaited<ReturnType<typeof attachAgent>> | undefined;
    try {
        mkdirSync(home);
        seedTestRelease(root);
        process.env.HOME = root;
        process.env.VERA_HOME = home;
        process.env.VERA_DESKTOP_DEV_CLI = cli;
        process.env.VERA_DESKTOP_BUN = process.execPath;
        const original = `${JSON.stringify({
            schema_version: VERA_CONFIG_SCHEMA_VERSION,
            model: "faux/test",
            approval_mode: "auto",
            context_limit: secret,
            cut_short_max_age_days: -1,
            extensions: [{ path: join(root, "disabled-extension"), enabled: false }, { path: secret }],
            permission_rules: [
                { name: "broken-shell-rule", when: { tool: "bash" }, then: secret },
                { name: "allow-write", when: { tool: "write" }, then: "allow" },
            ],
        }, null, 2)}\n`;
        writeFileSync(configPath, original);
        const effective = loadEffectiveVeraConfig();
        expect(effective?.setupRequired).toBe(false);
        expect(effective?.diagnostics).toHaveLength(4);
        host = await startResidentHost({
            home,
            config: effective!.config,
            inProcessWorker: true,
            startPageServer: async () => ({ url: "http://127.0.0.1:1/", pid: process.pid, port: 1, busyPort: undefined, close: async () => {} }),
            createAdapter: () => new FauxAdapter([
                toolCalls([
                    { type: "tool_call", id: "blocked", name: "bash", input: { command: `echo blocked > ${blockedPath}` } },
                    { type: "tool_call", id: "allowed", name: "write", input: { path: inputPath, content: "kept sibling\n" } },
                ]),
                textResponse("session complete"),
            ]),
        });
        const agent = await host.registry.create({ id: "config-recovery-session", workspace: root });
        client = await attachAgent({ socketPath: host.server.socketPath, agentId: agent.id });
        await client.send({ type: "prompt", content: "exercise the two tools" });
        while ((await client.receive(AbortSignal.timeout(10_000))).type !== "turn_finished") {}
        expect(existsSync(blockedPath)).toBe(false);
        expect(readFileSync(inputPath, "utf8")).toBe("kept sibling\n");
        const store = await SessionStore.open(join(defaultSessionDirectory(home), `${agent.id}.jsonl`));
        const results = store.messages().filter((message) => message.role === "tool_result");
        expect(results.some((message) => message.toolCallId === "blocked" && message.isError)).toBe(true);
        expect(results.some((message) => message.toolCallId === "allowed" && !message.isError)).toBe(true);

        const terminal = await runCli(["boot"]);
        expect(terminal.code).toBe(0);
        expectDiagnostics(`${terminal.stdout}\n${terminal.stderr}`, secret);
        const json = await runCli(["boot", "--json"]);
        expect(json.code).toBe(0);
        const jsonEvents = json.stdout.trim().split("\n").map((line) => JSON.parse(line) as { type: string; label?: string; status?: string; detail?: string });
        const warnings = jsonEvents.filter((event) => event.type === "check" && event.label === "Config");
        expect(warnings).toHaveLength(4);
        expectDiagnostics(JSON.stringify(warnings), secret);
        expect(jsonEvents.some((event) => event.type === "ready")).toBe(true);

        let desktop: UiState = INITIAL_STATE;
        let finish!: (event: DesktopEvent) => void;
        const desktopReady = new Promise<DesktopEvent>((resolve) => { finish = resolve; });
        const session = new BootSession(home, (event) => {
            desktop = reduceConnection(desktop, { type: "event", event });
            if (event.type === "ready" || event.type === "failed" || event.type === "missing_cli" || event.type === "build_changed") finish(event);
        }, () => undefined);
        session.start();
        const child = (session as unknown as { child: import("node:child_process").ChildProcessWithoutNullStreams }).child;
        child.kill = (() => { throw new Error("desktop boot child did not exit"); }) as typeof child.kill;
        const exited = once(child, "exit");
        try { expect((await desktopReady).type).toBe("ready"); }
        finally { child.stdin.end(); await exited; }
        expectDiagnostics(bannerFor(desktop)?.detail ?? "", secret);

        const doctor = await runCli(["doctor", "--config"]);
        expect(doctor.code).toBe(1);
        expectDiagnostics(`${doctor.stdout}\n${doctor.stderr}`, secret);
        expect(readFileSync(configPath, "utf8")).toBe(original);
        expect(readdirSync(home).filter((name) => name.startsWith("config.json.backup"))).toEqual([]);
    } finally {
        client?.close();
        await host?.close();
        for (const [name, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
        rmSync(root, { recursive: true, force: true });
    }
}, 20_000);

async function runCli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
    const child = Bun.spawn([process.execPath, cli, ...args], { env: { ...process.env }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return { code, stdout, stderr };
}

function expectDiagnostics(output: string, secret: string): void {
    for (const field of ["context_limit", "cut_short_max_age_days", "extensions[1]", "permission_rules[0]"]) expect(output).toContain(field);
    expect(output).not.toContain(secret);
}

function toolCalls(content: ToolCallContent[]): AssistantMessage {
    return { role: "assistant", content, source: { provider: "faux", api: "scripted", model: "test" }, usage: emptyUsage(), stopReason: "tool_use" };
}

function textResponse(text: string): AssistantMessage {
    return { role: "assistant", content: [{ type: "text", text }], source: { provider: "faux", api: "scripted", model: "test" }, usage: emptyUsage(), stopReason: "stop" };
}
