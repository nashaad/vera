import { expect, test } from "bun:test";
import { DISCOVER_CHANNEL, parseDiscoverMessage } from "../../extensions/discover/messages.ts";

test("Discover accepts only its bounded messages", () => {
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "select", model: "example" })).toEqual({ type: "select", model: "example" });
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "select", model: "example", provider: "Example provider one" })).toEqual({ type: "select", model: "example", provider: "Example provider one" });
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "add-to-chat", model: "example" })).toEqual({ type: "add-to-chat", model: "example" });
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "request-model-list" })).toEqual({ type: "request-model-list" });
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "pick" })).toEqual({ type: "pick" });
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "post" })).toEqual({ type: "post" });
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "only-mine", value: true })).toEqual({ type: "only-mine", value: true });
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "stop-sharing" })).toEqual({ type: "stop-sharing" });
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "post-models", models: ["one", "one", "two"] })).toEqual({ type: "post-models", models: ["one", "two"] });
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "open-post", url: "https://example.com/post" })).toEqual({ type: "open-post", url: "https://example.com/post" });
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "select", model: "example", extra: true })).toBeUndefined();
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "select", model: "x".repeat(257) })).toBeUndefined();
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "select", model: "example", provider: "x".repeat(257) })).toBeUndefined();
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "post-models", models: "example" })).toBeUndefined();
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "post-models", models: Array.from({ length: 501 }, (_, index) => String(index)) })).toBeUndefined();
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "open-post", url: "http://example.com/post" })).toBeUndefined();
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "open-post", url: `https://example.com/${"x".repeat(2048)}` })).toBeUndefined();
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "only-mine", value: "yes" })).toBeUndefined();
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "run-command", model: "example" })).toBeUndefined();
});
