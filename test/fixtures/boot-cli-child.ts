import { appendFileSync } from "node:fs";
import { runBoot } from "../../clients/cli/main.ts";
import type { BootQuestion } from "../../src/host/boot.ts";

const id = (process.argv[2] === "boot" ? "keep_fresh_runtime" : process.argv[2]) as BootQuestion["id"];
const exitFile = process.env.VERA_TEST_BOOT_EXIT_FILE;
if (exitFile !== undefined) process.on("exit", (code) => appendFileSync(exitFile, `exited:${code}\n`));
const exitCode = await runBoot(true, process.stdout, process.stderr, {}, {
    readPageServerUrl: async () => ({ unavailable: "not started" }),
    findOrStartHost: async (options) => {
        const confirm = options?.boot?.confirm;
        if (confirm === undefined) throw new Error("Boot did not supply a question handler");
        if (!await confirm({ id, text: "Continue?" })) throw new Error("declined");
        return {
            schema_version: 3,
            pid: 52,
            started_at: "2026-11-17T00:00:00.000Z",
            socket_path: "/unused/host.sock",
            build_id: "test-build",
        };
    },
});
process.exitCode = exitCode;
