import { expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";

import { adoptableWorkers } from "../../clients/host/launch.ts";
import * as processIdentity from "../../src/host/process-identity.ts";
import type { ResetDiscovery } from "../../src/host/reset-discovery.ts";
import { thisProcessBuildId } from "../../src/release/stamp.ts";

test.skipIf(process.platform === "win32")("@core adoption finds session processes under a symlinked home", async () => {
    const root = await mkdtemp("/tmp/vsl-");
    const home = join(root, "link");
    const target = join(root, "home");
    const runtime = join(home, "runtime");
    const startedAt = new Date().toISOString();
    const buildId = thisProcessBuildId();
    const record = {
        id: "w0", index: 0, pid: 12345, started_at: startedAt,
        socket_path: join(runtime, "w0.sock"), control_path: join(runtime, "control.sock"),
        build_id: buildId, host_pid: 12346, count: 1,
    };
    const alive = spyOn(processIdentity, "processIsAlive").mockImplementation((pid) => pid === record.pid);
    const identity = spyOn(processIdentity, "checkRecordIdentity").mockReturnValue("match");
    const server = createServer((socket) => socket.once("data", () => socket.end(`${JSON.stringify({
        type: "host_identity", pid: record.pid, started_at: startedAt, role: "worker", worker_id: "w0",
        worker_index: 0, worker_count: 1, worker_generation: 1, build_id: buildId,
    })}\n`)));
    try {
        await mkdir(join(target, "runtime", "workers"), { recursive: true });
        await symlink(target, home);
        await writeFile(join(runtime, "workers", "w0.json"), JSON.stringify(record));
        await new Promise<void>((resolve, reject) => server.once("error", reject).listen(record.socket_path, resolve));
        const realHome = await realpath(home);
        const discovery: ResetDiscovery = {
            home: realHome, runtime: join(realHome, "runtime"), socketPath: join(realHome, "runtime", "host.sock"),
            candidates: [{ pid: record.pid, role: "worker", startedAt: Date.parse(startedAt), command: "", proof: "launch_home", recorded: true }],
            lock: { state: "absent" }, records: [], workerRecords: [], unproven: [],
        };
        expect(await adoptableWorkers(discovery, home)).toEqual([record]);
    } finally {
        alive.mockRestore();
        identity.mockRestore();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await rm(root, { recursive: true, force: true });
    }
});
