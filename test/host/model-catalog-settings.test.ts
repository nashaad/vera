import { expect, test } from "bun:test";

import { providerCatalogsOf } from "../../src/host/model-catalog-settings.ts";

test("host catalog settings reject malformed refresh attempts", () => {
    const valid = { at: "2026-11-01T00:00:00Z", outcome: "failure" as const, hasSavedList: true };
    const rows = [
        { id: "crow", label: "Crow", lastAttempt: valid },
        { id: "gull", label: "Gull", lastAttempt: { ...valid, hasSavedList: "yes" } },
    ];
    expect(providerCatalogsOf({ providerCatalogs: rows } as never)).toEqual([
        { id: "crow", label: "Crow", lastAttempt: valid },
    ]);
});
