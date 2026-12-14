import { expect, test } from "bun:test";
import { resolveFeedUrl } from "../../src/host/config-feed-url.ts";

test("feed reference failures use no URL and name only setting and variable", () => {
    const entries: Record<string, unknown>[] = [];
    const log = (entry: Record<string, unknown>) => { entries.push(entry); };
    for (const value of [undefined, "", "not-a-url"]) {
        expect(resolveFeedUrl("{env:FEED_SECRET}", "model_feed_url", log, { FEED_SECRET: value })).toBeUndefined();
    }
    expect(entries).toHaveLength(3);
    for (const entry of entries) {
        expect(JSON.stringify(entry)).toContain("model_feed_url");
        expect(JSON.stringify(entry)).toContain("FEED_SECRET");
        expect(JSON.stringify(entry)).not.toContain("not-a-url");
    }
    expect(resolveFeedUrl("{env:FEED_SECRET}", "curated_models_url", log, { FEED_SECRET: "https://secret.example" })).toBe("https://secret.example");
    expect(resolveFeedUrl("", "curated_models_url", log)).toBe("");
    expect(resolveFeedUrl("https://literal.example", "model_feed_url", log)).toBe("https://literal.example");
});
