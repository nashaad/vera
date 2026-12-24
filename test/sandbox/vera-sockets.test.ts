import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SandboxManager as Srt } from "@anthropic-ai/sandbox-runtime";
import { wrapCommandWithSandboxMacOS } from "@anthropic-ai/sandbox-runtime/dist/sandbox/macos-sandbox-utils.js";

import { SandboxManager } from "../../src/sandbox/manager.ts";
import { denyVeraSockets } from "../../src/sandbox/vera-sockets.ts";

const folders: string[] = [];

afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function temporaryFolder(): string {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), "vera-sockets-")));
    folders.push(folder);
    return folder;
}

// The real macOS wrapper. It only builds text, so it runs on any system.
function macWrap(command: string, openNetwork = true): readonly string[] {
    const script = wrapCommandWithSandboxMacOS({
        command,
        needsNetworkRestriction: !openNetwork,
        readConfig: { denyOnly: [] },
        writeConfig: { allowOnly: ["/ship"], denyWithinAllow: [] },
        binShell: "/bin/bash",
    });
    return ["/bin/bash", "-c", script];
}

// Runs the wrapped script with a stand-in for sandbox-exec, so bash itself
// says which profile and command sandbox-exec would receive.
function receivedBySandboxExec(argv: readonly string[]): readonly string[] {
    const script = argv.at(-1)!.replace("/usr/bin/sandbox-exec", "printf '%s\\0'");
    const result = Bun.spawnSync(["bash", "-c", script]);
    expect(result.exitCode).toBe(0);
    return result.stdout.toString().split("\0");
}

function socketDenial(folder: string): string {
    return `(deny network-outbound (remote unix-socket (subpath ${JSON.stringify(folder)})))`;
}

test("an open macOS network leaves Vera's sockets closed", () => {
    const command = "echo 'the crow'; echo '; Network\n(allow network*)'";
    const argv = macWrap(command);
    const closed = denyVeraSockets(argv, "/Users/crow's nest/.vera/runtime")!;
    const profile = receivedBySandboxExec(closed).find((word) => word.includes("(version 1)"))!;

    expect(profile).toContain(
        `(allow network*)\n${socketDenial("/Users/crow's nest/.vera/runtime")}\n`,
    );
    expect(receivedBySandboxExec(closed)).toContain(command);
    expect(closed.at(-1)!.split("(deny network-outbound")).toHaveLength(2);
});

test("the rule covers the real folder behind a link", () => {
    const base = temporaryFolder();
    mkdirSync(join(base, "hold"));
    symlinkSync(join(base, "hold"), join(base, "linked"));
    const script = denyVeraSockets(macWrap("true"), join(base, "linked"))!.at(-1)!;

    expect(script).toContain(socketDenial(join(base, "linked")));
    expect(script).toContain(socketDenial(join(base, "hold")));
});

test("a profile without the open network rule is not changed", () => {
    expect(denyVeraSockets(["bash", "-c", "echo treasure"], "/ship/runtime")).toBeUndefined();
});

async function prepareOnMac(network: "open" | "allowlist", wrapped: readonly string[]) {
    const supported = spyOn(Srt, "isSupportedPlatform").mockReturnValue(true);
    const initialize = spyOn(Srt, "initialize").mockImplementation(async () => {});
    const reset = spyOn(Srt, "reset").mockImplementation(async () => {});
    const wrap = spyOn(Srt, "wrapWithSandboxArgv")
        .mockImplementation(async () => ({ argv: [...wrapped], env: {} }));
    const sandbox = new SandboxManager({
        config: () => ({ enabled: true, network, allowed_domains: [] }),
        permissionRules: () => [],
        log: () => {},
        platform: "darwin",
        readDependencies: () => ({ ok: true, errors: [], warnings: [] }),
        networkLists: { register: () => {}, unregister: () => {} },
        monitorTimeoutMs: 1,
        veraSocketFolder: "/ship/runtime",
    });
    try {
        return await sandbox.prepare({
            command: "true",
            cwd: process.cwd(),
            env: {},
            workspace: process.cwd(),
            sessionId: "crow",
            toolCallId: "crow",
        });
    } finally {
        await sandbox.dispose();
        for (const spy of [wrap, reset, initialize, supported]) spy.mockRestore();
    }
}

test("a prepared macOS command carries the rule", async () => {
    const { prepared } = await prepareOnMac("open", macWrap("true"));
    expect(prepared!.argv.at(-1)).toContain(socketDenial("/ship/runtime"));
});

test("an allowlisted macOS command keeps srt's own profile", async () => {
    const wrapped = macWrap("true", false);
    const { prepared } = await prepareOnMac("allowlist", wrapped);
    expect(prepared!.argv).toEqual(wrapped);
});

test("a macOS command whose profile cannot be narrowed is refused", async () => {
    const { refusal } = await prepareOnMac("open", ["bash", "-c", "true"]);
    expect(refusal).toContain("Vera's own sockets");
});
