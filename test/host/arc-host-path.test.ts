import { expect, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import * as arc from "../../packages/arc/src/index.ts";
import * as pageServer from "../../src/host/page-server-process.ts";
import * as lifecycle from "../../src/host/arc-lifecycle.ts";
import * as arcStore from "../../src/host/arc-store.ts";
import { startResidentHost, type ResidentHost } from "../../src/host/runtime.ts";
import * as sidecars from "../../src/host/sidecar-runtime.ts";
import { socketTest } from "../support/socket-probe.ts";

socketTest("@core the resident host reads identity only from its own arc store", async () => {
    const root = mkdtempSync(join(tmpdir(), "arc-host-path-"));
    const externalPath = join(root, "external", "arc.db");
    mkdirSync(dirname(externalPath), { recursive: true });
    writeFileSync(externalPath, "external database");
    writeFileSync(`${externalPath}-shm`, "external coordination");
    const homes = [join(root, "first"), join(root, "second")];
    const paths = homes.map((home) => join(home, "runtime", "arc.db"));
    const places = ["mbp", "mini"];
    for (let index = 0; index < homes.length; index++) {
        const store = arc.openArcStore({ path: paths[index]!, account: "crow", place: places[index]! });
        store.close();
    }

    const ownerSpy = spyOn(lifecycle, "createHostArcOwner");
    const openerSpy = spyOn(arcStore, "openHostArcStore");
    const identitySpy = spyOn(arc, "readArcStoreIdentity");
    const pageServerSpy = spyOn(pageServer, "startPageServerProcess").mockImplementation(async () => {
        throw new Error("Page server disabled for this test");
    });
    const sidecarSpy = spyOn(sidecars, "startSidecarRuntimeIfNeeded").mockReturnValue(null);
    const killSpy = spyOn(process, "kill").mockImplementation(() => {
        throw new Error("Unexpected process signal");
    });
    let host: ResidentHost | undefined;
    try {
        for (let index = 0; index < homes.length; index++) {
            const home = homes[index]!;
            host = await startResidentHost({
                home,
                socketPath: join(home, "host.sock"),
                lockPath: join(home, "host.json"),
                processWorker: false,
                inProcessWorker: false,
                skipStartupDiscovery: true,
                config: {
                    schema_version: 1,
                    provider: "stub",
                    model: "stub-model",
                    approval_mode: "auto",
                    curated_models_url: "",
                    providers: { stub: { protocol: "openai-chat", base_url: "http://127.0.0.1:9/v1", credential: "none" } },
                },
            });
            expect(ownerSpy.mock.calls.length).toBe(index + 1);
            const [passedPath] = ownerSpy.mock.calls[index]!;
            expect(passedPath).toBe(paths[index]!);
            const owner = ownerSpy.mock.results[index]!.value as ReturnType<typeof lifecycle.createHostArcOwner>;
            const status = await owner.status();
            expect(openerSpy.mock.calls.map(([path]) => path)).toEqual(paths.slice(0, index + 1));
            expect(status).toEqual({ state: "ready", account: "crow", place: places[index]! });
            expect(identitySpy.mock.calls.map(([path]) => path)).toEqual(paths.slice(0, index + 1));
            await host.close();
            host = undefined;
            expect((await owner.status()).state).toBe("unavailable");
        }
        expect(openerSpy.mock.calls.map(([path]) => path)).toEqual(paths);
        expect(readFileSync(externalPath, "utf8")).toBe("external database");
        expect(readFileSync(`${externalPath}-shm`, "utf8")).toBe("external coordination");
        expect(killSpy).not.toHaveBeenCalled();
    } finally {
        try {
            await host?.close();
        } finally {
            killSpy.mockRestore();
            sidecarSpy.mockRestore();
            pageServerSpy.mockRestore();
            identitySpy.mockRestore();
            openerSpy.mockRestore();
            ownerSpy.mockRestore();
            rmSync(root, { recursive: true, force: true });
        }
    }
});
