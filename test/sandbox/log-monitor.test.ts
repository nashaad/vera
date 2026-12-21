import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { denialFromMessage, startSandboxLogMonitor } from "../../src/sandbox/log-monitor.ts";

const COMMAND = "cmd-1";
const ENCODED = Buffer.from(COMMAND).toString("base64");
const TAG = `CMD64_${ENCODED}_END__abc123_SBX`;
const directories: string[] = [];

afterAll(() => {
    for (const directory of directories) rmSync(directory, { recursive: true, force: true });
});

test("a sandbox denial becomes a denial line with its attribution", () => {
    const denial = denialFromMessage(`Sandbox: bash(50504) deny(1) file-write-create /tmp/x\n${TAG}`);
    expect(denial).toMatchObject({
        line: "bash(50504) deny(1) file-write-create /tmp/x",
        encodedCommand: ENCODED,
    });
});

test("a message that names Sandbox without a denial is not a denial", () => {
    expect(denialFromMessage(`Sandbox: bash(1) allow file-read-data /x\n${TAG}`)).toBeUndefined();
});

test("a noisy service denial is dropped", () => {
    expect(denialFromMessage(`Sandbox: bash(1) deny(1) mach-lookup com.apple.analyticsd\n${TAG}`)).toBeUndefined();
    expect(denialFromMessage(`Sandbox: bash(1) deny(1) mach-lookup com.apple.diagnosticd\n${TAG}`)).toBeUndefined();
    expect(denialFromMessage(`Sandbox: bash(1) deny(1) mach-lookup mDNSResponder\n${TAG}`)).toBeUndefined();
});

test("a denial without an attribution tag still reports its line", () => {
    expect(denialFromMessage("Sandbox: bash(1) deny(1) file-write-create /x")).toMatchObject({
        line: "bash(1) deny(1) file-write-create /x",
        encodedCommand: undefined,
    });
});

test("the monitor reports denials after its first line, skipping lines that are not events", async () => {
    const directory = mkdtempSync(join(tmpdir(), "vera-log-monitor-"));
    directories.push(directory);
    const guard = join(directory, "guard");
    const event = JSON.stringify({ eventMessage: `Sandbox: bash(2) deny(1) file-write-create /y\n${TAG}` });
    writeFileSync(guard, [
        "#!/bin/sh",
        "echo 'Filtering the log data using \"...\"'",
        "echo 'not an event'",
        `printf '%s\\n' '${event}'`,
        "cat > /dev/null",
        "",
    ].join("\n"));
    chmodSync(guard, 0o755);

    const denials: string[] = [];
    const monitor = startSandboxLogMonitor({
        guardPath: guard,
        suffix: "abc123",
        onDenial: (denial) => denials.push(denial.line),
    });
    expect(await monitor.attached).toBe(true);
    await waitUntil(() => denials.length > 0);
    expect(denials).toEqual(["bash(2) deny(1) file-write-create /y"]);
    monitor.stop();
    monitor.stop();
});

test("a missing guard leaves the monitor unattached without throwing", async () => {
    const monitor = startSandboxLogMonitor({
        guardPath: join(tmpdir(), "vera-no-such-guard-binary"),
        suffix: "abc123",
        onDenial: () => undefined,
    });
    expect(await monitor.attached).toBe(false);
    monitor.stop();
});

async function waitUntil(condition: () => boolean): Promise<void> {
    const deadline = Date.now() + 5000;
    while (!condition() && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
}
