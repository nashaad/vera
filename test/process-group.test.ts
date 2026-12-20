import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { signalVerifiedProcessGroup, type ProcessGroupMember, type ProcessGroupReads } from "../src/process-group.ts";

const pid = 4242;
const startedAt = Date.UTC(2026, 10, 8, 12, 0, 0);
const record = { pid, started_at: new Date(startedAt).toISOString() };

function reads(signals: string[], overrides: ProcessGroupReads = {}): ProcessGroupReads {
    return {
        readProcessGroupSnapshot: () => [{ pid, group: pid, state: "S", startedAt }],
        kill: (target, signal) => { signals.push(`${signal}:${target}`); },
        ...overrides,
    };
}

/** Evaluates an expression against the real module in its own process, where `ps` is the given shell script. */
function evaluateWithPs(ps: string, expression: string): unknown {
    const directory = mkdtempSync(join(tmpdir(), "vera-ps-snapshot-"));
    try {
        writeFileSync(join(directory, "ps"), `#!/bin/sh\n${ps}\n`, { mode: 0o755 });
        const module = new URL("../src/process-group.ts", import.meta.url).href;
        const script = `import { readProcessGroupSnapshot, signalVerifiedProcessGroup } from ${JSON.stringify(module)};
            console.log(JSON.stringify(${expression}));`;
        return JSON.parse(execFileSync(process.execPath, ["-e", script], {
            encoding: "utf8",
            env: { ...process.env, PATH: `${directory}${delimiter}${process.env.PATH ?? ""}` },
        }));
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}

function readListing(output: string): ProcessGroupMember[] | undefined {
    const rows = evaluateWithPs(`echo '${output}'`, "readProcessGroupSnapshot() ?? null") as ProcessGroupMember[] | null;
    // JSON has no NaN, so an unreadable start time arrives as null.
    return rows?.map((row) => ({ ...row, startedAt: row.startedAt ?? Number.NaN }));
}

test("@core process group snapshots accept zero group IDs without signalling them", () => {
    const rows = readListing("2 0 S 00:01\n4242 4242 Ss 00:00")!;
    expect(rows).toMatchObject([{ pid: 2, group: 0, state: "S" }, { pid: 4242, group: 4242, state: "Ss" }]);
    const signals: string[] = [];
    const leader = rows[1]!;
    expect(signalVerifiedProcessGroup({ pid: leader.pid, started_at: new Date(leader.startedAt).toISOString() }, "SIGTERM", {
        reads: reads(signals, { readProcessGroupSnapshot: () => rows }),
    })).toBe("sent");
    expect(signals).toEqual(["SIGTERM:-4242"]);
    const zeroGroup = rows[0]!;
    expect(signalVerifiedProcessGroup({ pid: zeroGroup.pid, started_at: new Date(zeroGroup.startedAt).toISOString() }, "SIGKILL", {
        reads: reads(signals, { readProcessGroupSnapshot: () => rows }),
    })).toBe("not_group_leader");
    expect(signals).toEqual(["SIGTERM:-4242"]);
    for (const invalid of ["0 0 S 00:01", "2 -1 S 00:01", "2 ? S 00:01", "2 9007199254740992 S 00:01"]) {
        expect(readListing(invalid)).toBeUndefined();
    }
    for (const invalid of [-1, 0, 1]) {
        expect(signalVerifiedProcessGroup({ pid: invalid, started_at: record.started_at }, "SIGKILL", {
            reads: reads(signals),
        })).toBe("unverified");
    }
    expect(signals).toEqual(["SIGTERM:-4242"]);
});

test("@core an unreadable start time blocks only its own process group", () => {
    const rows = readListing("99 99 Z -\n4242 4242 Ss 00:00")!;
    const signals: string[] = [];
    const stop = (leader: number, started_at: string) => signalVerifiedProcessGroup({ pid: leader, started_at }, "SIGKILL", {
        reads: reads(signals, { readProcessGroupSnapshot: () => rows }),
    });
    expect(stop(99, record.started_at)).toBe("unverified");
    expect(signals).toEqual([]);
    expect(stop(4242, new Date().toISOString())).toBe("sent");
    expect(signals).toEqual(["SIGKILL:-4242"]);
});

test("@core a full listing that fails or omits the group falls back to its leader", () => {
    const leaderRow = "echo '4242 4242 Ss 00:00'";
    for (const [listing, leader, result] of [
        ["exit 1", leaderRow, "sent"],
        ["echo '2 ? S 00:01'", leaderRow, "sent"],
        ["echo '99 99 S 00:01'", leaderRow, "sent"],
        ["exit 1", "echo '4242 99 S 00:00'", "not_group_leader"],
        ["exit 1", "echo '4242 4242 Ss 10:00'", "replaced"],
        ["exit 1", "exit 1", "group_unverified"],
        ["echo '99 99 S 00:01'", "exit 1", "gone"],
    ] as const) {
        expect(evaluateWithPs(`case "$1" in -axo) ${listing};; *) ${leader};; esac`, `(() => {
            const signalled = [];
            const result = signalVerifiedProcessGroup({ pid: 4242, started_at: new Date().toISOString() }, "SIGKILL", {
                reads: { kill: (target) => { signalled.push(target); } },
            });
            return { result, signalled };
        })()`)).toEqual({ result, signalled: result === "sent" ? [-4242] : [] });
    }
});

test("a verified group leader receives the group signal", () => {
    const signals: string[] = [];
    expect(signalVerifiedProcessGroup(record, "SIGTERM", { reads: reads(signals) })).toBe("sent");
    expect(signals).toEqual([`SIGTERM:${-pid}`]);
});

test("a live group remains signalable after its leader exits", () => {
    const signals: string[] = [];
    const result = signalVerifiedProcessGroup(record, "SIGKILL", {
        reads: reads(signals, {
            readProcessGroupSnapshot: () => [{ pid: pid + 1, group: pid, state: "S", startedAt }],
        }),
        checkIdentity: () => "gone",
    });
    expect(result).toBe("sent");
    expect(signals).toEqual([`SIGKILL:${-pid}`]);
});

test("a nonleader, a reused leader, and a zombie-only orphan are not group signalled", () => {
    for (const scenario of ["nonleader", "replaced", "zombie"] as const) {
        const signals: string[] = [];
        const rows = scenario === "zombie"
            ? [{ pid: pid + 1, group: pid, state: "Z", startedAt }]
            : [{ pid, group: scenario === "nonleader" ? pid + 1 : pid,
                state: "S", startedAt: scenario === "replaced" ? startedAt + 60_000 : startedAt }];
        const result = signalVerifiedProcessGroup(record, "SIGKILL", {
            reads: reads(signals, { readProcessGroupSnapshot: () => rows }),
        });
        expect(result).toBe(scenario === "nonleader" ? "not_group_leader" : scenario === "replaced" ? "replaced" : "gone");
        expect(signals).toEqual([]);
    }
});

test("@core a verified group can exit between the snapshot and the signal", () => {
    for (const [code, expected] of [["ESRCH", "gone"], ["EPERM", "not_delivered"]] as const) {
        const result = signalVerifiedProcessGroup(record, "SIGTERM", {
            reads: reads([], { kill: () => { throw Object.assign(new Error(code), { code }); } }),
        });
        expect(result).toBe(expected);
    }
});

test("the last listing determines identity before a group signal", () => {
    const signals: string[] = [];
    let listings = 0;
    const result = signalVerifiedProcessGroup(record, "SIGKILL", {
        reads: reads(signals, {
            readProcessGroupSnapshot: () => {
                listings += 1;
                return [{ pid, group: pid, state: "S", startedAt: startedAt + 60_000 }];
            },
        }),
        checkIdentity: () => "same",
    });
    expect(result).toBe("replaced");
    expect(listings).toBe(1);
    expect(signals).toEqual([]);
});

test("an unreadable process listing or start time prevents the group signal", () => {
    for (const snapshot of [undefined, [{ pid, group: pid, state: "S", startedAt: Number.NaN }]]) {
        const signals: string[] = [];
        expect(signalVerifiedProcessGroup(record, "SIGKILL", {
            reads: reads(signals, { readProcessGroupSnapshot: () => snapshot }),
        })).toBe(snapshot === undefined ? "group_unverified" : "unverified");
        expect(signals).toEqual([]);
    }
});
