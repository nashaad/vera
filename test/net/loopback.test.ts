import { expect, test } from "bun:test";

import { parseMcpConfig } from "../../extensions/mcp/config.ts";
import {
    isLoopbackHostname,
    isNumericLoopbackHostname,
} from "../../src/net/loopback.ts";

test("loopback helpers accept only localhost or numeric loopback addresses", () => {
    for (const host of [
        "localhost",
        "LOCALHOST",
        "127.0.0.1",
        "127.1.2.3",
        "[::1]",
        "::1",
    ]) {
        expect(isLoopbackHostname(host)).toBe(true);
    }
    for (const host of [
        "",
        "127.evil.test",
        "127.0.0.1.evil.test",
        "localhost.evil",
        "128.0.0.1",
        "::2",
        "[::ffff:127.0.0.1]",
    ]) {
        expect(isLoopbackHostname(host)).toBe(false);
    }
    expect(isNumericLoopbackHostname("localhost")).toBe(false);
    expect(isNumericLoopbackHostname("127.0.0.1")).toBe(true);
    expect(isNumericLoopbackHostname("[::1]")).toBe(true);
    expect(isNumericLoopbackHostname("127.evil.test")).toBe(false);
});

test("MCP config refuses look-alike loopback OAuth endpoints", () => {
    expect(() => parseMcpConfig({
        servers: {
            x: {
                url: "https://example.test/mcp",
                auth: "oauth",
                redirectUri: "http://127.evil.test/callback",
            },
        },
    })).toThrow(/redirectUri/);
    expect(() => parseMcpConfig({
        servers: {
            x: {
                url: "https://example.test/mcp",
                auth: "oauth",
                authorizationEndpoint: "http://127.evil.test/authorize",
            },
        },
    })).toThrow(/authorizationEndpoint/);
    expect(() => parseMcpConfig({
        servers: {
            x: {
                url: "https://example.test/mcp",
                auth: "oauth",
                revokeUrl: "http://127.evil.test/revoke",
            },
        },
    })).toThrow(/revokeUrl/);
    expect(() => parseMcpConfig({
        servers: {
            x: {
                url: "https://example.test/mcp",
                auth: "oauth",
                redirectUri: "http://127.0.0.1:53682/callback",
            },
        },
    })).not.toThrow();
});
