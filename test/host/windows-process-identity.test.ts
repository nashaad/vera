import { expect, test } from "bun:test";
import { windowsProcessIdentity } from "../../src/host/windows-process-identity.ts";
import type { WindowsProcessEntry } from "../../src/windows-process-table.ts";

const startedAt = Date.parse("2026-01-01T00:00:00.000Z");
const record = { pid: 42, started_at: new Date(startedAt).toISOString() };
const filetime = (time: number): string => ((BigInt(time) + 11_644_473_600_000n) * 10_000n).toString();
const entry = (time: number): WindowsProcessEntry => ({ pid: 42, parentPid: 1, createdAt: filetime(time) });

test("@core Windows process identity distinguishes missing, replaced, matching, and unreadable processes", () => {
    expect(windowsProcessIdentity(record, undefined)).toBe("unknown");
    expect(windowsProcessIdentity(record, [])).toBe("gone");
    expect(windowsProcessIdentity(record, [entry(startedAt)])).toBe("match");
    expect(windowsProcessIdentity(record, [entry(startedAt + 11_000)])).toBe("mismatch");
    expect(windowsProcessIdentity(record, [{ pid: 42, parentPid: 1 }])).toBe("unknown");
    expect(windowsProcessIdentity({ ...record, started_at: "invalid" }, [entry(startedAt)])).toBe("unknown");
});
