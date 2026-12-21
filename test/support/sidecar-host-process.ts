import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { runResidentHostProcess } from "../../clients/host/process-lifecycle.ts";
import { startResidentHost } from "../../src/host/runtime.ts";
import { FauxAdapter } from "./faux-adapter.ts";

const root = requiredEnvironment("VERA_TEST_SIDECAR_ROOT");
const extension = requiredEnvironment("VERA_TEST_SIDECAR_EXTENSION");
const guardPath = requiredEnvironment("VERA_TEST_SIDECAR_GUARD");
const host = await startResidentHost({
    home: root,
    config: {
        schema_version: 1,
        provider: "openrouter",
        model: "faux/test",
        approval_mode: "auto",
        extensions: [{ path: extension, enabled: true, config: {} }],
    },
    createAdapter: () => new FauxAdapter([]),
    skipStartupDiscovery: true,
    inProcessWorker: true,
    buildId: "sidecar-test",
    socketPath: join(root, "host.sock"),
    lockPath: join(root, "host.json"),
    sessionDirectory: join(root, "sessions"),
    eventLogDirectory: join(root, "logs"),
    sidecarLogDirectory: join(root, "sidecar-logs"),
    sidecarGuardPath: guardPath,
});
await writeFile(join(root, "host-ready.json"), JSON.stringify({
    pid: process.pid,
    pageServerPid: host.pageServerPid,
}));
await runResidentHostProcess(host);

function requiredEnvironment(name: string): string {
    const value = process.env[name];
    if (value === undefined || value.length === 0) throw new Error(`${name} is required`);
    return value;
}
