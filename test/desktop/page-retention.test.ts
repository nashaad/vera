import { expect, test } from "bun:test";

import { samePageServerHome } from "../../clients/ui/src/pagepane/usePageServerPanes.ts";
import type { ServedPagesAnswer } from "../../clients/ui/src/protocol/bridge.ts";
import type { ReadyFacts } from "../../clients/ui/src/state/connection.ts";

function attached(home: string, url: string, pid = 1): { ready: ReadyFacts; pageServer: ServedPagesAnswer } {
    return {
        ready: { home, pid, buildId: "build", attachedAt: pid },
        pageServer: { ok: true, url, pages: [] },
    };
}

test("@core retained pages require the same home and page server origin after restart", () => {
    const before = attached("/one", "http://127.0.0.1:9001/", 10);
    expect(samePageServerHome(before, attached("/one", "http://127.0.0.1:9001/", 20))).toBe(true);
    expect(samePageServerHome(before, attached("/two", "http://127.0.0.1:9001/", 20))).toBe(false);
    expect(samePageServerHome(before, attached("/one", "http://127.0.0.1:9002/", 20))).toBe(false);
    expect(samePageServerHome(before, attached("/one", "http://localhost:9001/", 20))).toBe(false);
    expect(samePageServerHome(before, attached("/one", "not a URL", 20))).toBe(false);
    expect(samePageServerHome(attached("", "http://127.0.0.1:9001/"), attached("", "http://127.0.0.1:9001/"))).toBe(false);
    expect(samePageServerHome(attached("/one", "file:///one"), attached("/one", "file:///two"))).toBe(false);
});
