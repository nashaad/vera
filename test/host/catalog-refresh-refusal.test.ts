import { expect, test } from "bun:test";

import { boundedRefusalReason } from "../../src/host/catalog-refresh-refusal.ts";

test("boundedRefusalReason redacts a secret in raw and percent-encoded form", () => {
    const key = "sk-test/key+value";
    const message = `request to https://x.test/v1?k=${encodeURIComponent(key)} failed with ${key}`;
    const reason = boundedRefusalReason(message, [key]);
    expect(reason).not.toContain(key);
    expect(reason).not.toContain(encodeURIComponent(key));
    expect(reason).toBe("request to https://x.test/v1?k=[redacted] failed with [redacted]");
});

test("boundedRefusalReason redacts a query string wherever it appears", () => {
    const reason = boundedRefusalReason(
        "GET https://h.test/models?token=abc123 returned 401; retry token=abc123",
        ["token=abc123"],
    );
    expect(reason).toBe("GET https://h.test/models?[redacted] returned 401; retry [redacted]");
});

test("boundedRefusalReason redacts a user:password pair", () => {
    const reason = boundedRefusalReason(
        "connect ECONNREFUSED https://alice:hunter2@h.test/v1",
        ["alice:hunter2"],
    );
    expect(reason).toBe("connect ECONNREFUSED https://[redacted]@h.test/v1");
});

test("boundedRefusalReason caps a 5,000 character message at 300 characters", () => {
    const reason = boundedRefusalReason("a".repeat(5_000), []);
    expect(reason.length).toBe(300);
    expect(reason.endsWith("…")).toBe(true);
    expect(reason).toBe(`${"a".repeat(299)}…`);
});

test("boundedRefusalReason flattens newlines and tabs and drops other control characters", () => {
    const reason = boundedRefusalReason("first line\r\nsecond\tline\u0007\u001b end", []);
    expect(reason).toBe("first line  second line end");
});
