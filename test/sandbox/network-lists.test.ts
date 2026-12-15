import { SandboxManager as Srt } from "@anthropic-ai/sandbox-runtime";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { SandboxConfig } from "../../src/config/sandbox.ts";
import { SandboxManager } from "../../src/sandbox/manager.ts";

const mac = process.platform === "darwin";

function allowlist(domains: string[]): SandboxConfig {
    return { enabled: true, network: "allowlist", allowed_domains: domains };
}

function fakeNetworkLists() {
    const registered = new Map<string, string[]>();
    const unregistered: string[] = [];
    return {
        registered,
        unregistered,
        lists: {
            register(commandId: string, lists: { allowedDomains?: string[] }) {
                registered.set(commandId, [...(lists.allowedDomains ?? [])]);
            },
            unregister(commandId: string) {
                registered.delete(commandId);
                unregistered.push(commandId);
            },
        },
    };
}

function request(root: string, toolCallId: string) {
    return {
        command: "true",
        cwd: root,
        env: {},
        workspace: root,
        sessionId: "session-network",
        toolCallId,
    };
}

test("@core allowlist mode registers its domains under the command id until the command ends", async () => {
    if (!mac) return;
    const root = mkdtempSync(join(tmpdir(), "vera-sandbox-netlists-"));
    const fake = fakeNetworkLists();
    const sandbox = new SandboxManager({
        config: () => allowlist(["github.com"]),
        permissionRules: () => [],
        log: () => {},
        monitorTimeoutMs: 100,
        cleanupAfterCommand: () => {},
        networkLists: fake.lists,
    });
    try {
        const prepared = (await sandbox.prepare(request(root, "call-allow"))).prepared!;
        expect(fake.registered.get(prepared.commandId)).toEqual(["github.com"]);

        sandbox.commandEnded(prepared);
        expect(fake.registered.has(prepared.commandId)).toBe(false);
        expect(fake.unregistered).toEqual([prepared.commandId]);

        // A second end for the same wrap does not unregister again.
        sandbox.commandEnded(prepared);
        expect(fake.unregistered).toEqual([prepared.commandId]);
    } finally {
        await sandbox.dispose();
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core an unavailable sandbox leaves no network list registered", async () => {
    if (!mac) return;
    const root = mkdtempSync(join(tmpdir(), "vera-sandbox-netlists-"));
    const fake = fakeNetworkLists();
    const sandbox = new SandboxManager({
        config: () => allowlist(["github.com"]),
        permissionRules: () => [],
        log: () => {},
        cleanupAfterCommand: () => {},
        readDependencies: () => ({
            ok: false,
            reason: "test",
            errors: ["test"],
            warnings: [],
        }),
        networkLists: fake.lists,
    });
    try {
        const preparation = await sandbox.prepare(request(root, "call-unavailable"));
        expect(preparation.unwrapped?.reason).toBe("unavailable");
        expect(fake.registered.size).toBe(0);
    } finally {
        await sandbox.dispose();
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core a refused command registers no network list", async () => {
    if (!mac) return;
    const root = mkdtempSync(join(tmpdir(), "vera-sandbox-netlists-"));
    const fake = fakeNetworkLists();
    const sandbox = new SandboxManager({
        config: () => ({
            ...allowlist(["github.com"]),
            recovery_block_commands: true,
        }) as SandboxConfig,
        permissionRules: () => [],
        log: () => {},
        cleanupAfterCommand: () => {},
        networkLists: fake.lists,
    });
    try {
        const preparation = await sandbox.prepare(request(root, "call-refused"));
        expect(preparation.refusal).toBeDefined();
        expect(fake.registered.size).toBe(0);
        expect(fake.unregistered).toEqual([]);
    } finally {
        await sandbox.dispose();
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core open mode registers no network list", async () => {
    if (!mac) return;
    const root = mkdtempSync(join(tmpdir(), "vera-sandbox-netlists-"));
    const fake = fakeNetworkLists();
    const sandbox = new SandboxManager({
        config: () => ({ enabled: true, network: "open", allowed_domains: [] }),
        permissionRules: () => [],
        log: () => {},
        monitorTimeoutMs: 100,
        cleanupAfterCommand: () => {},
        networkLists: fake.lists,
    });
    try {
        const prepared = (await sandbox.prepare(request(root, "call-open"))).prepared!;
        expect(fake.registered.size).toBe(0);
        sandbox.commandEnded(prepared);
        expect(fake.registered.size).toBe(0);
    } finally {
        await sandbox.dispose();
        rmSync(root, { recursive: true, force: true });
    }
});

function modeManager(
    mode: { current: SandboxConfig },
    extra: { timeout?: number } = {},
) {
    const resets = { count: 0 };
    const fake = fakeNetworkLists();
    const sandbox = new SandboxManager({
        config: () => mode.current,
        permissionRules: () => [],
        log: () => {},
        monitorTimeoutMs: 100,
        cleanupAfterCommand: () => {},
        networkLists: fake.lists,
        resetRuntime: async () => {
            resets.count++;
            await Srt.reset();
        },
        ...(extra.timeout === undefined ? {} : { networkChangeTimeoutMs: extra.timeout }),
    });
    return { sandbox, resets, fake };
}

const open: SandboxConfig = { enabled: true, network: "open", allowed_domains: [] };

test("@core a network mode change with nothing running restarts srt once and the command runs", async () => {
    if (!mac) return;
    const root = mkdtempSync(join(tmpdir(), "vera-sandbox-netlists-"));
    const mode = { current: open };
    const { sandbox, resets, fake } = modeManager(mode);
    try {
        const first = (await sandbox.prepare(request(root, "a1"))).prepared!;
        sandbox.commandEnded(first);
        mode.current = allowlist(["github.com"]);
        const second = (await sandbox.prepare(request(root, "a2"))).prepared!;
        expect(resets.count).toBe(1);
        expect(fake.registered.get(second.commandId)).toEqual(["github.com"]);
        sandbox.commandEnded(second);
    } finally {
        await sandbox.dispose();
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core a network mode change waits for a running command, then restarts", async () => {
    if (!mac) return;
    const root = mkdtempSync(join(tmpdir(), "vera-sandbox-netlists-"));
    const mode = { current: open };
    const { sandbox, resets } = modeManager(mode);
    try {
        const running = (await sandbox.prepare(request(root, "b1"))).prepared!;
        mode.current = allowlist(["github.com"]);
        let settled = false;
        const next = sandbox.prepare(request(root, "b2")).then((p) => {
            settled = true;
            return p;
        });
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(settled).toBe(false);
        expect(resets.count).toBe(0);
        sandbox.commandEnded(running);
        const prepared = (await next).prepared!;
        expect(resets.count).toBe(1);
        sandbox.commandEnded(prepared);
    } finally {
        await sandbox.dispose();
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core a network mode change past the bound refuses and does not reset", async () => {
    if (!mac) return;
    const root = mkdtempSync(join(tmpdir(), "vera-sandbox-netlists-"));
    const mode = { current: open };
    const { sandbox, resets } = modeManager(mode, { timeout: 200 });
    try {
        const running = (await sandbox.prepare(request(root, "c1"))).prepared!;
        mode.current = allowlist(["github.com"]);
        const refused = await sandbox.prepare(request(root, "c2"));
        expect(refused.refusal).toBe(
            "The sandbox network setting changes once running sandboxed commands finish. Stop them or try again.",
        );
        expect(resets.count).toBe(0);
        sandbox.commandEnded(running);
        const retry = (await sandbox.prepare(request(root, "c3"))).prepared!;
        expect(resets.count).toBe(1);
        sandbox.commandEnded(retry);
    } finally {
        await sandbox.dispose();
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core the same network mode never resets", async () => {
    if (!mac) return;
    const root = mkdtempSync(join(tmpdir(), "vera-sandbox-netlists-"));
    const mode = { current: allowlist(["github.com"]) };
    const { sandbox, resets } = modeManager(mode);
    try {
        const a = (await sandbox.prepare(request(root, "d1"))).prepared!;
        mode.current = allowlist(["example.com"]);
        const b = (await sandbox.prepare(request(root, "d2"))).prepared!;
        expect(resets.count).toBe(0);
        sandbox.commandEnded(a);
        sandbox.commandEnded(b);
    } finally {
        await sandbox.dispose();
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core two commands queued behind a network mode change share one restart", async () => {
    if (!mac) return;
    const root = mkdtempSync(join(tmpdir(), "vera-sandbox-netlists-"));
    const mode = { current: open };
    const { sandbox, resets } = modeManager(mode);
    try {
        const running = (await sandbox.prepare(request(root, "e1"))).prepared!;
        mode.current = allowlist(["github.com"]);
        const p2 = sandbox.prepare(request(root, "e2"));
        const p3 = sandbox.prepare(request(root, "e3"));
        await new Promise((resolve) => setTimeout(resolve, 100));
        sandbox.commandEnded(running);
        const [a, b] = await Promise.all([p2, p3]);
        expect(resets.count).toBe(1);
        sandbox.commandEnded(a.prepared!);
        sandbox.commandEnded(b.prepared!);
    } finally {
        await sandbox.dispose();
        rmSync(root, { recursive: true, force: true });
    }
});
