import { expect, test } from "bun:test";

import { usageLocation } from "../../clients/page-server/usage-location.ts";

test("a usage link opens one session on the all-time range", () => {
    expect(usageLocation("?session=3f6e7a20-1b2c-4d5e-8f90-123456789abc&window=all")).toEqual({
        session: "3f6e7a20-1b2c-4d5e-8f90-123456789abc",
        window: "all",
    });
});

test("an unknown range and an unsafe session id fall back safely", () => {
    expect(usageLocation("?window=year&session=..%2Fetc")).toEqual({ window: "7d" });
    expect(usageLocation("")).toEqual({ window: "7d" });
});
