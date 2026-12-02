import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    RELEASE_ANNEX_NAME,
    RELEASE_CLI_NAME,
    RELEASE_HOST_NAME,
    RELEASE_SESSION_WORKER_NAME,
    RELEASE_SUPERVISOR_NAME,
    RELEASE_WORKER_NAME,
} from "../../src/release/layout.ts";
import { writeSelfContainedWrappers } from "../../src/release/wrappers.ts";

test("@core release wrappers dispatch every role through one executable", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-release-wrappers-"));
    writeSelfContainedWrappers(root);
    for (const [name, role] of [
        [RELEASE_CLI_NAME, "cli"],
        [RELEASE_HOST_NAME, "host"],
        [RELEASE_WORKER_NAME, "worker"],
        [RELEASE_SESSION_WORKER_NAME, "session-worker"],
        [RELEASE_ANNEX_NAME, "annex"],
        [RELEASE_SUPERVISOR_NAME, "supervisor"],
    ] as const) {
        const wrapper = readFileSync(join(root, name), "utf8");
        expect(wrapper).toContain("/vera-bin");
        expect(wrapper).toContain(`--vera-role=${role}`);
    }
});

test("@core release launcher dispatches arc and preserves fallback status", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-arc-launcher-"));
    try {
        writeSelfContainedWrappers(root);
        const arc = join(root, "vera-arc");
        writeFileSync(join(root, "vera-bin"), '#!/bin/sh\nprintf "fallback:%s\\n" "$*"\nexit 7\n', { mode: 0o755 });
        const run = (...args: string[]) => Bun.spawnSync([join(root, RELEASE_CLI_NAME), ...args], { stdout: "pipe", stderr: "pipe" });
        writeFileSync(arc, '#!/bin/sh\nprintf "arc:%s\\n" "$*"\nexit 42\n', { mode: 0o755 });
        let result = run("arc", "task", "list");
        expect(result.exitCode).toBe(42);
        expect(result.stdout.toString()).toBe("arc:arc task list\n");
        result = run("other");
        expect(result.exitCode).toBe(7);
        expect(result.stdout.toString()).toBe("fallback:--vera-role=cli other\n");
        writeFileSync(arc, "#!/bin/sh\nexit 86\n", { mode: 0o755 });
        result = run("arc", "task", "list");
        expect(result.exitCode).toBe(7);
        expect(result.stdout.toString()).toBe("fallback:--vera-role=cli arc task list\n");
        rmSync(arc);
        expect(run("arc").exitCode).toBe(7);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
