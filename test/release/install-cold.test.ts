import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { HostLockRecord } from "../../src/host/lockfile.ts";
import type { StopWhenIdleOptions } from "../../src/host/force-stop.ts";
import { installRelease } from "../../src/release/install.ts";
import type { ReleaseManifest } from "../../src/release/manifest.ts";

function options(prefix: string, stops: StopWhenIdleOptions[], alive: boolean) {
    return {
        prefix,
        pack: async () => ({ releaseRoot: join(prefix, "nowhere"), manifest: { build_id: "vera-new" } as ReleaseManifest }),
        // The release here is a stand-in, so the start check is stubbed. These tests are about stopping the host.
        selfCheck: async () => undefined,
        verify: () => {},
        readLiveHost: async () => ({ pid: 4242, build_id: "vera-old" } as HostLockRecord),
        stopHost: async (stop: StopWhenIdleOptions) => { stops.push(stop); return { pid: 4242, endedBy: "stopped" as const }; },
        isAlive: () => alive,
        hostExitWaitMs: 0,
        report: () => {},
    };
}

test("an update stops the idle host without a target build instead of handing off", async () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-cold-"));
    try {
        const stops: StopWhenIdleOptions[] = [];
        let handedOff = false;
        const outcome = await installRelease({
            ...options(prefix, stops, true),
            handOff: async () => { handedOff = true; return { kind: "accepted", buildId: "vera-new" }; },
        });
        expect(stops).toHaveLength(1);
        expect(stops[0]!.targetBuildId).toBeUndefined();
        expect(stops[0]!.update).toBe(true);
        expect(handedOff).toBe(false);
        expect(outcome.kind).toBe("not_moved");
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

test("the hot hand-off is still available when asked for", async () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-cold-"));
    try {
        const stops: StopWhenIdleOptions[] = [];
        const outcome = await installRelease({
            ...options(prefix, stops, true),
            hotHandOff: true,
            handOff: async () => ({ kind: "accepted", buildId: "vera-new" }),
        });
        expect(stops).toEqual([]);
        expect(outcome.kind).toBe("accepted");
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

test("a host that is gone a moment after its stop answer does not hold the update", async () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-cold-"));
    try {
        const stops: StopWhenIdleOptions[] = [];
        let checks = 0;
        // Past the stop, the update goes on to activate; the stand-in release has no stamp, so that is where it ends.
        await expect(installRelease({
            ...options(prefix, stops, true),
            isAlive: () => { checks += 1; return checks < 3; },
            hostExitWaitMs: 2_000,
        })).rejects.toThrow("No release stamp");
        expect(checks).toBe(3);
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

test("the hot hand-off checks the new build before the host is asked to switch", async () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-cold-"));
    try {
        const stops: StopWhenIdleOptions[] = [];
        let handedOff = false;
        await expect(installRelease({
            ...options(prefix, stops, true),
            hotHandOff: true,
            selfCheck: async () => "the host did not report ready",
            handOff: async () => { handedOff = true; return { kind: "accepted", buildId: "vera-new" }; },
        })).rejects.toThrow("did not start (the host did not report ready)");
        expect(handedOff).toBe(false);
        expect(stops).toEqual([]);
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});
