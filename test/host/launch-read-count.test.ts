import { expect, test } from "bun:test";

import { findOrStartResidentHost } from "../../clients/host/launch.ts";
import type { HostLockfile, HostLockRecord, VerifiedHostLock } from "../../src/host/lockfile.ts";
import { HOST_PROTOCOL_VERSION } from "../../src/host/protocol.ts";
import { thisProcessBuildId } from "../../src/release/stamp.ts";
import { RetainedReleaseMissingError } from "../../src/release/dispatch.ts";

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
