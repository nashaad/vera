import { isUsageSessionId } from "../../src/page-server/usage-ids.ts";
import type { UsageWindowId } from "../../src/page-server/usage-report.ts";

const WINDOWS: readonly UsageWindowId[] = ["today", "7d", "30d", "all"];

export interface UsageLocation {
    readonly window: UsageWindowId;
    readonly session?: string;
}

// A link from a session can open one session's detail with the all-time window.
export function usageLocation(search: string): UsageLocation {
    const params = new URLSearchParams(search);
    const requested = params.get("window");
    const session = params.get("session");
    return {
        window: (WINDOWS as readonly string[]).includes(requested ?? "")
            ? requested as UsageWindowId
            : "7d",
        ...(isUsageSessionId(session) ? { session } : {}),
    };
}
