import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { findOrStartResidentHost } from "../../clients/host/launch.ts";
import type { HostLockfile, HostLockRecord, VerifiedHostLock } from "../../src/host/lockfile.ts";
import { HOST_PROTOCOL_VERSION } from "../../src/host/protocol.ts";
import { thisProcessBuildId } from "../../src/release/stamp.ts";
import { RetainedReleaseMissingError } from "../../src/release/dispatch.ts";
import type { BootCheck } from "../../src/host/boot.ts";
import { VERA_CONFIG_SCHEMA_VERSION } from "../../src/config.ts";
import { seedTestRelease } from "../support/seed-test-release.ts";

test("@core standalone discovery still dispatches to a different host build", async () => {
    const record: HostLockRecord = {
        schema_version: 3, pid: 101, started_at: "2026-01-01T00:00:00.000Z",
        socket_path: "/tmp/test-host.sock", build_id: "vera-nonexistent-hostreads-test-release",
    };
    const lockfile: HostLockfile = {
        publish: async () => { throw new Error("must not publish"); },
        read: async () => record,
    };
    await expect(findOrStartResidentHost({ lockfile })).rejects.toBeInstanceOf(RetainedReleaseMissingError);
});

test("@core standalone host discovery reads and identifies a running host once", async () => {
    const record: HostLockRecord = {
        schema_version: 3,
        pid: 101,
        started_at: "2026-01-01T00:00:00.000Z",
        socket_path: "/tmp/test-host.sock",
        build_id: thisProcessBuildId(),
    };
    const identity = {
        pid: record.pid,
        started_at: record.started_at,
        protocol_version: HOST_PROTOCOL_VERSION,
        build_id: record.build_id,
        capabilities: ["arc.v1"],
    };
    let reads = 0;
    let identities = 0;
    const inspect = async (): Promise<VerifiedHostLock> => {
        reads += 1;
        identities += 1;
        return { record, identity };
    };
    const lockfile: HostLockfile = {
        publish: async () => { throw new Error("must not publish"); },
        read: async () => (await inspect()).record,
        readWithIdentity: inspect,
    };
    let observed: VerifiedHostLock | undefined;
    expect(await findOrStartResidentHost({
        lockfile,
        onVerifiedHost: (host) => { observed = host; },
    })).toEqual(record);
    expect(reads).toBe(1);
    expect(identities).toBe(1);
    expect(observed).toEqual({ record, identity });
});

test("@core an invalid optional setting warns once without inspecting a healthy host", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-warn-"));
    const home = join(root, "home");
    const previousHome = process.env.HOME;
    const previousVeraHome = process.env.VERA_HOME;
    const original = JSON.stringify({ schema_version: VERA_CONFIG_SCHEMA_VERSION, model: "example/model", context_limit: -1 });
    try {
        seedTestRelease(root);
        mkdirSync(home);
        writeFileSync(join(home, "config.json"), original);
        process.env.HOME = root;
        process.env.VERA_HOME = home;
        const record: HostLockRecord = {
            schema_version: 3,
            pid: 101,
            started_at: "2026-01-01T00:00:00.000Z",
            socket_path: join(home, "runtime", "host.sock"),
            build_id: thisProcessBuildId(),
        };
        const identity = { pid: record.pid, started_at: record.started_at, protocol_version: HOST_PROTOCOL_VERSION, build_id: record.build_id };
        let reads = 0;
        const lockfile: HostLockfile = {
            publish: async () => { throw new Error("must not publish"); },
            read: async () => { throw new Error("must not read without identity"); },
            readWithIdentity: async () => { reads += 1; return { record, identity }; },
        };
        const events: BootCheck[] = [];
        const rendered: BootCheck[][] = [];
        const attached = await findOrStartResidentHost({
            lockfile,
            boot: {
                onCheck: (check) => events.push(check),
                render: (checks) => rendered.push([...checks]),
                onWaiting: () => { throw new Error("must not wait for a boot lock"); },
            },
        });
        expect(attached).toEqual(record);
        expect(reads).toBe(1);
        expect(existsSync(join(home, "boot.lock"))).toBe(false);
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({ label: "Config", status: "warn" });
        expect(events[0]?.detail).toContain("context_limit");
        expect(rendered).toEqual([events]);
        expect(readFileSync(join(home, "config.json"), "utf8")).toBe(original);
    } finally {
        if (previousHome === undefined) delete process.env.HOME;
        else process.env.HOME = previousHome;
        if (previousVeraHome === undefined) delete process.env.VERA_HOME;
        else process.env.VERA_HOME = previousVeraHome;
        rmSync(root, { recursive: true, force: true });
    }
});
