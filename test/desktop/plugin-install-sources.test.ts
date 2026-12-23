import { expect, test } from "bun:test";

import { createInstallSources, INSTALL_SOURCE_LIMIT } from "../../clients/desktop/src/plugin-install-sources.ts";

function clock(start = 0) {
    let at = start;
    return {
        now: () => at,
        advance: (ms: number) => {
            at += ms;
        },
    };
}

test("a later preview keeps an open install sheet's token", () => {
    const time = clock();
    const sources = createInstallSources({ ttlMs: 60_000, now: time.now });
    sources.add("sheet", { source: "/plugins/slack" });
    sources.add("focus", { source: "/plugins/slack" });
    expect(sources.take("sheet")).toEqual({ source: "/plugins/slack" });
});

test("a token is taken once", () => {
    const sources = createInstallSources({ ttlMs: 60_000, now: clock().now });
    sources.add("sheet", { source: "/plugins/slack" });
    expect(sources.take("sheet")).toEqual({ source: "/plugins/slack" });
    expect(sources.take("sheet")).toBeUndefined();
});

test("an expired token is refused and dropped", () => {
    const time = clock();
    const sources = createInstallSources({ ttlMs: 1_000, now: time.now });
    sources.add("sheet", { source: "/plugins/slack" });
    time.advance(1_000);
    expect(sources.take("sheet")).toBeUndefined();
});

test("adding a token drops only the expired ones", () => {
    const time = clock();
    const sources = createInstallSources({ ttlMs: 1_000, now: time.now });
    sources.add("old", { source: "/plugins/old" });
    time.advance(600);
    sources.add("fresh", { source: "/plugins/fresh" });
    time.advance(600);
    sources.add("newest", { source: "/plugins/newest" });
    expect(sources.take("old")).toBeUndefined();
    expect(sources.take("fresh")).toEqual({ source: "/plugins/fresh" });
});

test("the map holds at most the limit and removes the oldest first", () => {
    const sources = createInstallSources({ ttlMs: 60_000, now: clock().now });
    for (let index = 0; index <= INSTALL_SOURCE_LIMIT; index += 1) {
        sources.add(`token-${index}`, { source: `/plugins/${index}` });
    }
    expect(sources.take("token-0")).toBeUndefined();
    expect(sources.take("token-1")).toEqual({ source: "/plugins/1" });
    expect(sources.take(`token-${INSTALL_SOURCE_LIMIT}`)).toEqual({ source: `/plugins/${INSTALL_SOURCE_LIMIT}` });
});

test("a held catalog id travels with its folder and is absent for a picked folder", () => {
    const sources = createInstallSources({ ttlMs: 60_000, now: clock().now });
    sources.add("catalog", { source: "/plugins/slack", catalog: "slack" });
    sources.add("picked", { source: "/Users/me/slack" });
    expect(sources.take("catalog")).toEqual({ source: "/plugins/slack", catalog: "slack" });
    expect(sources.take("picked")).toEqual({ source: "/Users/me/slack" });
});
