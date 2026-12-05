import { expect } from "bun:test";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { BootSession } from "../../clients/desktop/src/boot.ts";
import type { DesktopEvent } from "../../clients/ui/src/protocol/bridge.ts";
import { bannerFor, INITIAL_STATE, reduceConnection, type UiState } from "../../clients/ui/src/state/connection.ts";
import { VERA_CONFIG_SCHEMA_VERSION } from "../../src/config.ts";
import { HOST_PROTOCOL_VERSION } from "../../src/host/protocol.ts";
import { thisProcessBuildId } from "../../src/release/stamp.ts";
import { seedTestRelease } from "../support/seed-test-release.ts";
import { socketTest } from "../support/socket-probe.ts";

socketTest("@core desktop reconnect refreshes configuration warnings after repair", async () => {
    const root = mkdtempSync(join(tmpdir(), "vbr-"));
    const home = join(root, "h");
    const runtime = join(home, "runtime");
    const socketPath = join(runtime, "host.sock");
    const configPath = join(home, "config.json");
    const previous = {
        HOME: process.env.HOME,
        VERA_HOME: process.env.VERA_HOME,
        VERA_DESKTOP_DEV_CLI: process.env.VERA_DESKTOP_DEV_CLI,
        VERA_DESKTOP_BUN: process.env.VERA_DESKTOP_BUN,
    };
    let state: UiState = INITIAL_STATE;
    const events: DesktopEvent[] = [];
    const server = createServer((socket) => {
        let input = "";
        socket.on("data", (chunk) => {
            input += chunk.toString();
            if (!input.includes("\n")) return;
            const request = JSON.parse(input.slice(0, input.indexOf("\n"))) as { type: string };
            if (request.type === "host_identity") {
                socket.end(`${JSON.stringify({
                    type: "host_identity", pid: process.pid, started_at: startedAt,
                    protocol_version: HOST_PROTOCOL_VERSION, build_id: buildId,
                })}\n`);
            } else socket.end();
        });
    });
    const startedAt = new Date(Date.now() - process.uptime() * 1_000).toISOString();
    let buildId = "";
    let listening = false;
    try {
        seedTestRelease(root);
        mkdirSync(runtime, { recursive: true });
        process.env.HOME = root;
        process.env.VERA_HOME = home;
        process.env.VERA_DESKTOP_DEV_CLI = fileURLToPath(new URL("../../clients/cli/main.ts", import.meta.url));
        process.env.VERA_DESKTOP_BUN = process.execPath;
        buildId = thisProcessBuildId();
        writeFileSync(join(runtime, "host.json"), JSON.stringify({
            schema_version: 3, pid: process.pid, started_at: startedAt, socket_path: socketPath, build_id: buildId,
        }));
        await new Promise<void>((resolve, reject) => {
            server.once("error", reject);
            server.listen(socketPath, () => { listening = true; resolve(); });
        });

        const boot = async (): Promise<void> => {
            let finish!: (event: DesktopEvent) => void;
            const result = new Promise<DesktopEvent>((resolve) => { finish = resolve; });
            const session = new BootSession(home, (event) => {
                events.push(event);
                state = reduceConnection(state, { type: "event", event });
                if (event.type === "ready" || event.type === "failed" || event.type === "missing_cli" || event.type === "build_changed") finish(event);
            }, () => undefined);
            session.start();
            const child = (session as unknown as { child: import("node:child_process").ChildProcessWithoutNullStreams }).child;
            child.kill = (() => { throw new Error("boot child did not exit after stdin closed"); }) as typeof child.kill;
            const exited = once(child, "exit");
            try {
                const outcome = await result;
                expect(outcome.type).toBe("ready");
            } finally {
                child.stdin.end();
                await exited;
            }
        };

        const first = JSON.stringify({ schema_version: VERA_CONFIG_SCHEMA_VERSION, model: "example/model", context_limit: -1 });
        writeFileSync(configPath, first);
        await boot();
        expect(bannerFor(state)?.detail).toContain("context_limit");
        expect(readFileSync(configPath, "utf8")).toBe(first);

        writeFileSync(configPath, JSON.stringify({ schema_version: VERA_CONFIG_SCHEMA_VERSION, model: "example/model", cut_short_max_age_days: -2 }));
        await boot();
        expect(bannerFor(state)?.detail).toContain("cut_short_max_age_days");
        expect(bannerFor(state)?.detail).not.toContain("context_limit");

        writeFileSync(configPath, JSON.stringify({ schema_version: VERA_CONFIG_SCHEMA_VERSION, model: "example/model" }));
        await boot();
        expect(state.phase).toBe("attached");
        expect(bannerFor(state)).toBeUndefined();
        expect(events.filter((event) => event.type === "boot_warning")).toHaveLength(2);
    } finally {
        if (listening) await new Promise<void>((resolve) => server.close(() => resolve()));
        for (const [name, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
        rmSync(root, { recursive: true, force: true });
    }
}, 20_000);
