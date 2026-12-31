import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { SandboxManager as Srt } from "@anthropic-ai/sandbox-runtime";

import type { SandboxConfig } from "../../src/config/sandbox.ts";
import type { HostLogEntry } from "../../src/host/host-log.ts";
import { SandboxManager } from "../../src/sandbox/manager.ts";
import type { SandboxPreparedCommand } from "../../src/sandbox/types.ts";

const enabled: SandboxConfig = {
    enabled: true,
    network: "open",
    allowed_domains: [],
};

test("@core settle waits for a late denial after an unlisted one arrived", async () => {
    const entries: HostLogEntry[] = [];
    const sandbox = new SandboxManager({
        config: () => enabled,
        permissionRules: () => [],
        log: (entry) => entries.push(entry),
        platform: "darwin",
    });
    const store = Srt.getSandboxViolationStore();
    const commandId = `settle-${randomUUID()}`;
    const encodedCommand = Buffer.from(commandId).toString("base64");
    const prepared: SandboxPreparedCommand = {
        argv: [],
        env: {},
        commandId,
        sessionId: "session-settle",
        toolCallId: "call-settle",
        command: "mv .vera .vera-old",
        violationsBefore: store.getTotalCount(),
    };
    // srt logs sysctl and system-info denials before a command's real denial.
    store.addViolation({
        encodedCommand,
        line: "bash(1) deny(1) sysctl-read kern.iossupportversion",
        timestamp: new Date(),
    });
    const settling = sandbox.settle(prepared, 1);
    // Observed arrival: the reported denial lands a few dozen milliseconds
    // after the unlisted line, past the first tick of the bounded wait.
    setTimeout(() => {
        store.addViolation({
            encodedCommand,
            line: "mv(1) deny(1) file-write-unlink /work/repo/.vera",
            timestamp: new Date(),
        });
    }, 30);
    const settled = await settling;
    expect(settled.suffix).toContain("Blocked by sandbox:");
    expect(settled.suffix).toContain("write /work/repo/.vera");
    expect(entries).toContainEqual(expect.objectContaining({
        type: "sandbox_violation",
        command_id: commandId,
        kind: "write",
        target: "/work/repo/.vera",
    }));
});

test("@core settle waits for a late denial after an unlisted one on a zero exit", async () => {
    const entries: HostLogEntry[] = [];
    const sandbox = new SandboxManager({
        config: () => enabled,
        permissionRules: () => [],
        log: (entry) => entries.push(entry),
        platform: "darwin",
    });
    const store = Srt.getSandboxViolationStore();
    const commandId = `settle-zero-${randomUUID()}`;
    const encodedCommand = Buffer.from(commandId).toString("base64");
    const prepared: SandboxPreparedCommand = {
        argv: [],
        env: {},
        commandId,
        sessionId: "session-settle",
        toolCallId: "call-settle-zero",
        command: "printf denied > outside || true",
        violationsBefore: store.getTotalCount(),
    };
    store.addViolation({
        encodedCommand,
        line: "bash(1) deny(1) sysctl-read kern.iossupportversion",
        timestamp: new Date(),
    });
    const settling = sandbox.settle(prepared, 0);
    setTimeout(() => {
        store.addViolation({
            encodedCommand,
            line: "bash(1) deny(1) file-write-create /work/repo/outside",
            timestamp: new Date(),
        });
    }, 30);
    const settled = await settling;
    expect(settled.suffix).toContain("Blocked by sandbox:");
    expect(settled.suffix).toContain("write /work/repo/outside");
    expect(entries).toContainEqual(expect.objectContaining({
        type: "sandbox_command",
        command_id: commandId,
        exit_code: 0,
        violations: 1,
    }));
});

test("@core settle stops at once when a clean exit has no denial recorded", async () => {
    const entries: HostLogEntry[] = [];
    const sandbox = new SandboxManager({
        config: () => enabled,
        permissionRules: () => [],
        log: (entry) => entries.push(entry),
        platform: "darwin",
    });
    const store = Srt.getSandboxViolationStore();
    const commandId = `settle-quiet-${randomUUID()}`;
    const encodedCommand = Buffer.from(commandId).toString("base64");
    const prepared: SandboxPreparedCommand = {
        argv: [],
        env: {},
        commandId,
        sessionId: "session-settle",
        toolCallId: "call-settle-quiet",
        command: "echo ok",
        violationsBefore: store.getTotalCount(),
    };
    const settling = sandbox.settle(prepared, 0);
    const late = setTimeout(() => {
        store.addViolation({
            encodedCommand,
            line: "bash(1) deny(1) file-write-create /work/repo/outside",
            timestamp: new Date(),
        });
    }, 25);
    const settled = await settling;
    clearTimeout(late);
    expect(settled.suffix).toBe("");
    expect(entries).toContainEqual(expect.objectContaining({
        type: "sandbox_command",
        command_id: commandId,
        exit_code: 0,
        violations: 0,
    }));
});
