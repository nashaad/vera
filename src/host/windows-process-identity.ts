import { windowsFiletimeToEpochMs, type WindowsProcessEntry } from "../windows-process-table.ts";
import { START_TIME_TOLERANCE_MS } from "./process-identity.ts";

export type WindowsProcessIdentity = "gone" | "match" | "mismatch" | "unknown";

export function windowsProcessIdentity(
    record: { readonly pid: number; readonly started_at: string },
    table: readonly WindowsProcessEntry[] | undefined,
): WindowsProcessIdentity {
    if (table === undefined) return "unknown";
    const entry = table.find((process) => process.pid === record.pid);
    if (entry === undefined) return "gone";
    if (entry.createdAt === undefined) return "unknown";
    const startedAt = windowsFiletimeToEpochMs(entry.createdAt);
    const recordedAt = Date.parse(record.started_at);
    if (startedAt === undefined || !Number.isFinite(recordedAt)) return "unknown";
    return Math.abs(startedAt - recordedAt) <= START_TIME_TOLERANCE_MS ? "match" : "mismatch";
}
