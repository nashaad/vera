import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import { join } from "node:path";

import { recoverPoolCrashedTurns } from "../../src/host/pool/crash-scan.ts";
import { RestartLedger } from "../../src/host/pool/restart-ledger.ts";

test("@core pooled recovery does not recreate a cleared crash", async () => {
    const home = await fs.mkdtemp(join(await fs.realpath(process.env.TMPDIR ?? "/tmp"), "vera-scan-"));
    try {
        const lockPath = join(home, "host.json");
        const recordPath = join(home, "restarts", "ledger.jsonl");
        const at = new Date().toISOString();
        await fs.writeFile(lockPath, JSON.stringify({ schema_version: 3, pid: 2_147_483_646,
            started_at: at, socket_path: join(home, "host.sock"), build_id: "previous" }));
        const ledger = new RestartLedger(recordPath);
        await ledger.append({ session_id: "cut", cause: "crash", at });
        await ledger.clear("cut");
        let record: ((id: string) => Promise<void>) | undefined;
        const result = await recoverPoolCrashedTurns({ lockPath, sessionDirectory: home, recordPath, ledger,
            owner: () => "w", timeoutMs: 2_000, setRecorder: (next) => { record = next; },
            workers: [{ id: "w", ready: () => true, discover: async () => {
                await record!("cut");
                await record!("another");
                return [];
            }, recover: async () => "done" }],
        });
        expect(result).toEqual({ recorded: ["another"], failures: [] });
        expect((await ledger.list()).map((row) => row.session_id)).toEqual(["another"]);
    } finally {
        await fs.rm(home, { recursive: true, force: true });
    }
});

test("the crash scan deadline includes candidate enumeration", async () => {
    await fs.mkdir("/tmp/vera-dev", { recursive: true });
    const home = await fs.mkdtemp(join(await fs.realpath("/tmp/vera-dev"), "pd-deadline-"));
    const directory = join(home, "runtime", "sessions");
    await fs.mkdir(directory, { recursive: true });
    const lockPath = join(home, "runtime", "host.json");
    await fs.writeFile(lockPath, JSON.stringify({
        schema_version: 3, pid: 2_147_483_646, started_at: new Date(Date.now() - 60_000).toISOString(),
        socket_path: join(home, "runtime", "host.sock"), build_id: "crashed-build",
    }));
    const listing = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const original = fs.readdir;
    const probe = spyOn(fs, "readdir").mockImplementation((async (path: Parameters<typeof fs.readdir>[0], ...args: unknown[]) => {
        if (String(path) === directory) {
            listing.resolve();
            await release.promise;
        }
        return await Reflect.apply(original, fs, [path, ...args]);
    }) as typeof fs.readdir);
    try {
        const scan = recoverPoolCrashedTurns({
            lockPath, sessionDirectory: directory, recordPath: join(home, "runtime", "restart-records.json"),
            workers: [], owner: () => "w0", ledger: new RestartLedger(join(home, "runtime", "restart-records.json")),
            setRecorder: () => {}, timeoutMs: 100,
        });
        void scan.catch(() => {});
        await listing.promise;
        await expect(scan).rejects.toThrow("Session crash scan exceeded its deadline.");
    } finally {
        release.resolve();
        probe.mockRestore();
        await fs.rm(home, { recursive: true, force: true });
    }
});
