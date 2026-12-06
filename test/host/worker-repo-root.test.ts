import { expect, test } from "bun:test";

import type { VeraConfig } from "../../src/config.ts";
import { processWorkerStartOptions } from "../../src/host/pool/process-worker.ts";
import { workerRuntimeOptions } from "../../src/host/pool/worker-control.ts";
import type { StartResidentHostOptions } from "../../src/host/runtime.ts";

const config = {} as VeraConfig;
const sessionOptions = {
    config,
    home: "/home",
    configPath: "/home/config.json",
    blockedDirectory: "/home/blocked",
    modelFailureLedgerPath: "/home/failures.jsonl",
};
const pluginWorkerExtensions = { entries: [], owners: [] };

test("projectRoot reaches the worker runtime through the bootstrap's repoRoot", () => {
    const hostOptions = { config, projectRoot: "/work/repo" } as StartResidentHostOptions;
    const bootstrap = processWorkerStartOptions(hostOptions, sessionOptions, pluginWorkerExtensions);
    expect(bootstrap.repoRoot).toBe("/work/repo");
    expect(workerRuntimeOptions(bootstrap).projectRoot).toBe("/work/repo");
});

test("an absent projectRoot stays absent through the worker bootstrap", () => {
    const bootstrap = processWorkerStartOptions({ config }, sessionOptions, pluginWorkerExtensions);
    expect(bootstrap.repoRoot).toBeUndefined();
    expect(workerRuntimeOptions(bootstrap).projectRoot).toBeUndefined();
});
