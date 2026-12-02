import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    ensureResidentHost,
    HostReplacementBusyError,
} from "../../src/host/discovery.ts";
import type {
    HostLockfile,
    HostLockRecord,
} from "../../src/host/lockfile.ts";
import {
    createHostLockfile,
    HostLockUnreadableError,
    HostProtocolMismatchError,
} from "../../src/host/lockfile.ts";
import { HOST_PROTOCOL_VERSION } from "../../src/host/protocol.ts";
import { thisProcessBuildId } from "../../src/release/stamp.ts";

const runningHost: HostLockRecord = {
    schema_version: 1,
    pid: 101,
    started_at: "2026-07-17T12:00:00.000Z",
    socket_path: "/tmp/vera-host.sock",
    build_id: thisProcessBuildId(),
};

test("@core host discovery uses a supplied verified record without reading again", async () => {
    const host = await ensureResidentHost({
        initialHost: runningHost,
        lockfile: {
            publish: async () => { throw new Error("must not publish"); },
            read: async () => { throw new Error("must not read again"); },
        },
        startHost: () => { throw new Error("must not start"); },
    });
    expect(host).toEqual(runningHost);
});

test("@core host discovery checks the build of a supplied record", async () => {
    await expect(ensureResidentHost({
        initialHost: { ...runningHost, build_id: "another-build" },
        lockfile: scriptedLockfile([]),
        startHost: () => { throw new Error("must not start"); },
    })).rejects.toThrow("They cannot attach");
});

test("@core replacement refusal rediscoveries do not reuse an earlier supplied host", async () => {
    const replacement = { ...runningHost, pid: 202, started_at: "2026-08-30T12:00:00.000Z" };
    const host = await ensureResidentHost({
        initialHost: runningHost,
        lockfile: scriptedLockfile([replacement]),
        replaceExisting: true,
        shutdownForReplacement: async () => ({ type: "shutdown_for_replacement_refused", reason: "identity_mismatch" }),
        startHost: () => { throw new Error("must not start"); },
    });
    expect(host).toEqual(replacement);
});

test("host discovery reuses an already verified resident host", async () => {
    let starts = 0;
    const host = await ensureResidentHost({
        lockfile: scriptedLockfile([runningHost]),
        startHost: () => {
            starts += 1;
        },
    });

    expect(host).toEqual(runningHost);
    expect(starts).toBe(0);
});

test("two clients attach to one healthy host without asking it to shut down", async () => {
    let shutdownRequests = 0;
    const shutdownForReplacement = async () => {
        shutdownRequests += 1;
        return undefined;
    };
    const shutdownIfIdle = async () => {
        shutdownRequests += 1;
        return undefined;
    };
    const attach = () =>
        ensureResidentHost({
            lockfile: scriptedLockfile([runningHost]),
            confirmBusyUpgrade: () => true,
            startHost: () => {
                throw new Error("must not start");
            },
            shutdownForReplacement,
            shutdownIfIdle,
        });

    const [clientA, clientB] = await Promise.all([attach(), attach()]);

    expect(clientA).toEqual(runningHost);
    expect(clientB).toEqual(runningHost);
    expect(shutdownRequests).toBe(0);
});

test("clients from two projects reuse the same resident host", async () => {
    let starts = 0;
    const hostA = await ensureResidentHost({
        lockfile: scriptedLockfile([runningHost]),
        startHost: () => {
            starts += 1;
        },
    });
    const hostB = await ensureResidentHost({
        lockfile: scriptedLockfile([{
            ...runningHost,
            project_root: "/checkouts/other",
        }]),
        startHost: () => {
            starts += 1;
        },
    });

    expect(hostA.pid).toBe(runningHost.pid);
    expect(hostB.pid).toBe(runningHost.pid);
    expect(starts).toBe(0);
});

test("host discovery starts once and waits for a verified lock record", async () => {
    let starts = 0;
    let now = 0;
    const waits: number[] = [];
    const host = await ensureResidentHost({
        lockfile: scriptedLockfile([undefined, undefined, runningHost]),
        startHost: () => {
            starts += 1;
        },
        startupTimeoutMs: 100,
        pollIntervalMs: 25,
        now: () => now,
        wait: async (delayMs) => {
            waits.push(delayMs);
            now += delayMs;
        },
    });

    expect(host).toEqual(runningHost);
    expect(starts).toBe(1);
    expect(waits).toEqual([25]);
});

test("host discovery does not start over an incompatible live host", async () => {
    let starts = 0;
    const mismatch = new HostProtocolMismatchError(101);
    const lockfile: HostLockfile = {
        publish(): Promise<HostLockRecord> {
            throw new Error("not used");
        },
        read(): Promise<HostLockRecord | undefined> {
            return Promise.reject(mismatch);
        },
    };

    await expect(ensureResidentHost({
        lockfile,
        startHost: () => {
            starts += 1;
        },
    })).rejects.toBe(mismatch);
    expect(starts).toBe(0);
});

test("host discovery never asks an unknown or newer host to shut down", async () => {
    for (const actualVersion of [undefined, HOST_PROTOCOL_VERSION + 1]) {
        const mismatch = new HostProtocolMismatchError(
            101,
            actualVersion,
            runningHost.started_at,
            runningHost.socket_path,
        );
        let shutdownRequests = 0;
        await expect(ensureResidentHost({
            lockfile: {
                publish(): Promise<HostLockRecord> {
                    throw new Error("not used");
                },
                read(): Promise<HostLockRecord | undefined> {
                    return Promise.reject(mismatch);
                },
            },
            startHost(): void {
                throw new Error("must not start");
            },
            shutdownIfIdle: async () => {
                shutdownRequests += 1;
                return undefined;
            },
        })).rejects.toBe(mismatch);
        expect(shutdownRequests).toBe(0);
    }
});

test("host discovery replaces an incompatible host only after idle shutdown", async () => {
    const mismatch = new HostProtocolMismatchError(
        101,
        2,
        runningHost.started_at,
        runningHost.socket_path,
    );
    let reads = 0;
    let starts = 0;
    const lockfile: HostLockfile = {
        publish(): Promise<HostLockRecord> {
            throw new Error("not used");
        },
        read(): Promise<HostLockRecord | undefined> {
            reads += 1;
            if (reads <= 2) {
                return Promise.reject(mismatch);
            }
            return Promise.resolve(reads === 3 ? undefined : runningHost);
        },
    };

    const host = await ensureResidentHost({
        lockfile,
        startHost: () => {
            starts += 1;
        },
        shutdownIfIdle: async (socketPath, identity) => {
            expect(socketPath).toBe(runningHost.socket_path);
            expect(identity).toMatchObject({
                pid: 101,
                started_at: runningHost.started_at,
                protocol_version: 2,
            });
            return {
                type: "shutdown_if_idle_accepted",
                pid: 101,
                started_at: runningHost.started_at,
            };
        },
        shutdownForReplacement: async () => undefined,
        wait: async () => {},
    });

    expect(host).toEqual(runningHost);
    expect(starts).toBe(1);
});

test("host discovery prefers graceful replacement over attachment-free shutdown", async () => {
    const origin = { pid: 456, client_kind: "tui", command: "reconnect host", session_id: "s1" };
    const mismatch = new HostProtocolMismatchError(
        101,
        31,
        runningHost.started_at,
        runningHost.socket_path,
    );
    let reads = 0;
    let idleRequests = 0;
    let starts = 0;
    const host = await ensureResidentHost({
        requester: origin,
        lockfile: {
            publish(): Promise<HostLockRecord> {
                throw new Error("not used");
            },
            read(): Promise<HostLockRecord | undefined> {
                reads += 1;
                if (reads <= 2) return Promise.reject(mismatch);
                return Promise.resolve(reads === 3 ? undefined : runningHost);
            },
        },
        startHost: () => {
            starts += 1;
        },
        shutdownForReplacement: async (socketPath, identity, requester, sentOrigin) => {
            expect(socketPath).toBe(runningHost.socket_path);
            expect(identity).toMatchObject({ pid: 101 });
            expect(requester).toBe(HOST_PROTOCOL_VERSION);
            expect(sentOrigin).toEqual(origin);
            return {
                type: "shutdown_for_replacement_accepted",
                pid: 101,
                started_at: runningHost.started_at,
            };
        },
        shutdownIfIdle: async () => {
            idleRequests += 1;
            return undefined;
        },
        wait: async () => {},
    });

    expect(host).toEqual(runningHost);
    expect(idleRequests).toBe(0);
    expect(starts).toBe(1);
});

test("host discovery leaves a busy incompatible host running", async () => {
    const mismatch = new HostProtocolMismatchError(
        101,
        2,
        runningHost.started_at,
        runningHost.socket_path,
    );
    const lockfile: HostLockfile = {
        publish(): Promise<HostLockRecord> {
            throw new Error("not used");
        },
        read(): Promise<HostLockRecord | undefined> {
            return Promise.reject(mismatch);
        },
    };

    await expect(ensureResidentHost({
        lockfile,
        startHost(): void {
            throw new Error("must not start");
        },
        shutdownIfIdle: async () => ({
            type: "shutdown_if_idle_refused",
            reason: "busy",
        }),
        shutdownForReplacement: async () => undefined,
    })).rejects.toBe(mismatch);
});

test("host discovery can confirm and replace a busy older host", async () => {
    const mismatch = new HostProtocolMismatchError(
        101,
        2,
        runningHost.started_at,
        runningHost.socket_path,
    );
    let reads = 0;
    let terminated: number | undefined;
    let starts = 0;
    const host = await ensureResidentHost({
        lockfile: {
            publish(): Promise<HostLockRecord> {
                throw new Error("not used");
            },
            read(): Promise<HostLockRecord | undefined> {
                reads += 1;
                if (reads === 1) return Promise.reject(mismatch);
                if (reads === 2) return Promise.reject(mismatch);
                if (reads === 3 || reads === 4) {
                    return Promise.resolve(undefined);
                }
                return Promise.resolve(runningHost);
            },
        },
        startHost: () => {
            starts += 1;
        },
        shutdownIfIdle: async () => ({
            type: "shutdown_if_idle_refused",
            reason: "busy",
        }),
        shutdownForReplacement: async () => undefined,
        confirmBusyUpgrade: async () => true,
        terminateHost: async (pid) => {
            terminated = pid;
        },
        wait: async () => {},
    });

    expect(host).toEqual(runningHost);
    expect(terminated).toBe(101);
    expect(starts).toBe(1);
});

test("replaceExisting on a busy older-protocol host does not terminate", async () => {
    const mismatch = new HostProtocolMismatchError(
        101,
        2,
        runningHost.started_at,
        runningHost.socket_path,
    );
    let terminated = 0;
    await expect(ensureResidentHost({
        lockfile: {
            publish(): Promise<HostLockRecord> {
                throw new Error("not used");
            },
            read(): Promise<HostLockRecord | undefined> {
                return Promise.reject(mismatch);
            },
        },
        replaceExisting: true,
        startHost: () => {
            throw new Error("must not start");
        },
        shutdownIfIdle: async () => ({
            type: "shutdown_if_idle_refused",
            reason: "busy",
        }),
        shutdownForReplacement: async () => undefined,
        confirmBusyUpgrade: () => true,
        terminateHost: () => {
            terminated += 1;
        },
        wait: async () => {},
    })).rejects.toBeInstanceOf(HostReplacementBusyError);
    expect(terminated).toBe(0);
});

test("replaceExisting shuts down a healthy host and starts another", async () => {
    const replacementHost: HostLockRecord = {
        ...runningHost,
        pid: 202,
        started_at: "2026-08-30T12:00:00.000Z",
    };
    let starts = 0;
    let terminated = 0;
    const host = await ensureResidentHost({
        lockfile: scriptedLockfile([
            runningHost,
            undefined,
            undefined,
            replacementHost,
        ]),
        replaceExisting: true,
        startHost: () => {
            starts += 1;
        },
        shutdownForReplacement: async (socketPath, identity, requester) => {
            expect(socketPath).toBe(runningHost.socket_path);
            expect(identity).toEqual({
                pid: runningHost.pid,
                started_at: runningHost.started_at,
                protocol_version: HOST_PROTOCOL_VERSION,
            });
            expect(requester).toBe(HOST_PROTOCOL_VERSION);
            return {
                type: "shutdown_for_replacement_accepted",
                pid: runningHost.pid,
                started_at: runningHost.started_at,
            };
        },
        terminateHost: () => {
            terminated += 1;
        },
        wait: async () => {},
    });

    expect(host).toEqual(replacementHost);
    expect(starts).toBe(1);
    expect(terminated).toBe(0);
});

test("replaceExisting on a busy host does not terminate the pid", async () => {
    let starts = 0;
    let terminated = 0;
    await expect(ensureResidentHost({
        lockfile: scriptedLockfile([runningHost]),
        replaceExisting: true,
        startHost: () => {
            starts += 1;
        },
        shutdownForReplacement: async () => ({
            type: "shutdown_for_replacement_refused",
            reason: "busy",
        }),
        shutdownIfIdle: async () => ({
            type: "shutdown_if_idle_refused",
            reason: "busy",
        }),
        confirmBusyUpgrade: () => true,
        terminateHost: () => {
            terminated += 1;
        },
        wait: async () => {},
    })).rejects.toBeInstanceOf(HostReplacementBusyError);
    expect(starts).toBe(0);
    expect(terminated).toBe(0);
});

test("host discovery stops at one fixed startup deadline", async () => {
    let now = 0;
    await expect(ensureResidentHost({
        lockfile: scriptedLockfile([undefined]),
        startHost(): void {},
        startupTimeoutMs: 50,
        pollIntervalMs: 30,
        now: () => now,
        wait: async (delayMs) => {
            now += delayMs;
        },
    })).rejects.toThrow("Resident host did not start before its deadline");
    expect(now).toBe(50);
});

test("replacement shutdown and startup share one fixed deadline", async () => {
    const mismatch = new HostProtocolMismatchError(
        101,
        31,
        runningHost.started_at,
        runningHost.socket_path,
    );
    let reads = 0;
    let now = 0;
    let starts = 0;
    const waits: number[] = [];
    await expect(ensureResidentHost({
        lockfile: {
            publish(): Promise<HostLockRecord> {
                throw new Error("not used");
            },
            read(): Promise<HostLockRecord | undefined> {
                reads += 1;
                if (reads <= 2) return Promise.reject(mismatch);
                return Promise.resolve(undefined);
            },
        },
        startHost: () => {
            starts += 1;
        },
        shutdownForReplacement: async () => ({
            type: "shutdown_for_replacement_accepted",
            pid: 101,
            started_at: runningHost.started_at,
        }),
        startupTimeoutMs: 50,
        pollIntervalMs: 30,
        now: () => now,
        wait: async (delayMs) => {
            waits.push(delayMs);
            now += delayMs;
        },
    })).rejects.toThrow("Resident host did not start before its deadline");
    expect(starts).toBe(1);
    expect(waits).toEqual([30, 20]);
});

test("host discovery requires positive timing limits", async () => {
    await expect(ensureResidentHost({
        lockfile: scriptedLockfile([]),
        startHost(): void {},
        startupTimeoutMs: 0,
    })).rejects.toThrow("host startup timeout must be a positive finite number");
    await expect(ensureResidentHost({
        lockfile: scriptedLockfile([]),
        startHost(): void {},
        pollIntervalMs: Number.POSITIVE_INFINITY,
    })).rejects.toThrow("host polling interval must be a positive finite number");
});

test("replaceExisting waits for a host whose lockfile start time is not a time to leave", async () => {
    // read() heals the start time from the answering host; diagnose() reports
    // the file as written once the host stops answering.
    const lockOnDisk: HostLockRecord = { ...runningHost, started_at: "not a time" };
    const replacementHost: HostLockRecord = {
        ...runningHost,
        pid: 202,
        started_at: "2026-08-30T12:00:00.000Z",
    };
    let reads = 0;
    let silentPolls = 2;
    let hostGone = false;
    let starts = 0;
    const lockfile: HostLockfile = {
        publish(): Promise<HostLockRecord> {
            throw new Error("not used");
        },
        async read(): Promise<HostLockRecord | undefined> {
            reads += 1;
            if (reads === 1) return runningHost;
            return starts > 0 ? replacementHost : undefined;
        },
        async diagnose() {
            if (silentPolls > 0) {
                silentPolls -= 1;
                return { record: lockOnDisk, wedged: true };
            }
            hostGone = true;
            return {};
        },
    };

    const host = await ensureResidentHost({
        lockfile,
        replaceExisting: true,
        startHost: () => {
            expect(hostGone).toBe(true);
            starts += 1;
        },
        shutdownForReplacement: async () => ({
            type: "shutdown_for_replacement_accepted",
            pid: runningHost.pid,
            started_at: runningHost.started_at,
        }),
        terminateHost: () => {
            throw new Error("must not terminate");
        },
        terminateWedgedHost: () => {
            throw new Error("must not terminate");
        },
        wait: async () => {},
    });

    expect(host).toEqual(replacementHost);
    expect(silentPolls).toBe(0);
    expect(starts).toBe(1);
});

function scriptedLockfile(
    readings: Array<HostLockRecord | undefined>,
): HostLockfile {
    return {
        publish(): Promise<HostLockRecord> {
            throw new Error("not used");
        },
        async read(): Promise<HostLockRecord | undefined> {
            return readings.shift();
        },
    };
}

function withDamagedLock(
    source: string,
    run: (path: string) => Promise<void>,
): Promise<void> {
    const root = mkdtempSync(join(tmpdir(), "vera-discovery-damaged-"));
    const path = join(root, "host.json");
    writeFileSync(path, source);
    return run(path).finally(() => rmSync(root, { recursive: true, force: true }));
}

const looksLikeVera = {
    isProcessAlive: () => true,
    readStartedAt: () => Date.parse(runningHost.started_at),
    readCommand: () => "bun /opt/vera/share/vera/current/clients/host/main.ts",
};

test("host discovery starts no host over a damaged lock that may hold one", async () => {
    for (const source of ["partial json", '{"schema_version": 3, "pid": 101, "star']) {
        await withDamagedLock(source, async (path) => {
            let starts = 0;
            const error = await ensureResidentHost({
                lockfile: createHostLockfile({
                    path,
                    socketPath: runningHost.socket_path,
                    inspectSocket: async () => undefined,
                    ...looksLikeVera,
                }),
                startHost: () => {
                    starts += 1;
                },
                wait: async () => {},
            }).then(() => undefined, (thrown: unknown) => thrown);

            expect(error).toBeInstanceOf(HostLockUnreadableError);
            expect((error as HostLockUnreadableError).lockPath).toBe(path);
            expect(starts).toBe(0);
        });
    }
});

test("host discovery starts a host when a damaged lock is stale", async () => {
    await withDamagedLock('{"schema_version": 3, "pid": 101, "star', async (path) => {
        let starts = 0;
        const lockfile = createHostLockfile({
            path,
            socketPath: runningHost.socket_path,
            inspectSocket: async () => undefined,
            isProcessAlive: () => false,
        });
        const started = ensureResidentHost({
            lockfile: {
                publish: () => lockfile.publish(),
                read: async () => starts === 0 ? lockfile.read() : runningHost,
            },
            startHost: () => {
                starts += 1;
            },
            wait: async () => {},
        });

        expect(await started).toEqual(runningHost);
        expect(starts).toBe(1);
    });
});
