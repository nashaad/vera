import { expect, test } from "bun:test";
import { catalogRefreshSummary } from "../../clients/tui/main/pool-admission.ts";

test("catalog refresh summary includes each provider failure reason", () => {
    const summary = catalogRefreshSummary({} as never, [
        { provider: "crow", before: 2, reason: "timeout" },
        { provider: "gull", before: 0, after: 1 },
        { provider: "tern", before: 1, reason: "unavailable" },
    ]);
    expect(summary).toBe("Refreshed 1 catalogs, 1 new models. Could not refresh: crow: timeout, tern: unavailable.");
});
