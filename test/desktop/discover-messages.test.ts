import { expect, test } from "bun:test";
import { DISCOVER_CHANNEL, parseDiscoverMessage } from "../../extensions/discover/messages.ts";

test("Discover accepts only its three bounded messages", () => {
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "select", model: "example" })).toEqual({ type: "select", model: "example" });
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "add-to-chat", model: "example" })).toEqual({ type: "add-to-chat", model: "example" });
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "request-model-list" })).toEqual({ type: "request-model-list" });
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "select", model: "example", extra: true })).toBeUndefined();
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "select", model: "x".repeat(257) })).toBeUndefined();
    expect(parseDiscoverMessage({ channel: DISCOVER_CHANNEL, type: "run-command", model: "example" })).toBeUndefined();
});
