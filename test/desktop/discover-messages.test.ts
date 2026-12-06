import { expect, test } from "bun:test";
import { DISCOVER_CHANNEL, parseDiscoverMessage } from "../../extensions/discover/messages.ts";

test("Discover accepts only its bounded messages", () => {
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "select", model: "example" })).toEqual({ type: "select", model: "example" });
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "select", model: "example", provider: "Example provider one" })).toEqual({ type: "select", model: "example", provider: "Example provider one" });
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "add-to-chat", model: "example" })).toEqual({ type: "add-to-chat", model: "example" });
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "pick" })).toEqual({ type: "pick" });
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "post" })).toEqual({ type: "post" });
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "open-post", url: "https://example.com/post" })).toEqual({ type: "open-post", url: "https://example.com/post" });
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "select", model: "example", extra: true })).toBeUndefined();
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "select", model: "x".repeat(257) })).toBeUndefined();
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "select", model: "example", provider: "x".repeat(257) })).toBeUndefined();
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "open-post", url: "http://example.com/post" })).toBeUndefined();
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "open-post", url: `https://example.com/${"x".repeat(2048)}` })).toBeUndefined();
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "run-command", model: "example" })).toBeUndefined();
});

test("Discover refuses the removed sharing messages", () => {
    for (const type of ["request-model-list", "only-mine", "stop-sharing", "post-models"]) {
        expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type })).toBeUndefined();
    }
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "post-models", models: ["one"] })).toBeUndefined();
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "only-mine", value: true })).toBeUndefined();
});
