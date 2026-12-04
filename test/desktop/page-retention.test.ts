import { expect, test } from "bun:test";

import { sameAnnexHome } from "../../clients/ui/src/pagepane/useAnnexPanes.ts";
import type { AnnexPagesAnswer } from "../../clients/ui/src/protocol/bridge.ts";
import type { ReadyFacts } from "../../clients/ui/src/state/connection.ts";

function attached(home: string, url: string, pid = 1): { ready: ReadyFacts; annex: AnnexPagesAnswer } {
    return {
        ready: { home, pid, buildId: "build", attachedAt: pid },
        annex: { ok: true, url, pages: [] },
    };
}

test("@core retained pages require the same home and annex origin after restart", () => {
    const before = attached("/one", "http://127.0.0.1:9001/", 10);
    expect(sameAnnexHome(before, attached("/one", "http://127.0.0.1:9001/", 20))).toBe(true);
    expect(sameAnnexHome(before, attached("/two", "http://127.0.0.1:9001/", 20))).toBe(false);
    expect(sameAnnexHome(before, attached("/one", "http://127.0.0.1:9002/", 20))).toBe(false);
    expect(sameAnnexHome(before, attached("/one", "http://localhost:9001/", 20))).toBe(false);
    expect(sameAnnexHome(before, attached("/one", "not a URL", 20))).toBe(false);
    expect(sameAnnexHome(attached("", "http://127.0.0.1:9001/"), attached("", "http://127.0.0.1:9001/"))).toBe(false);
    expect(sameAnnexHome(attached("/one", "file:///one"), attached("/one", "file:///two"))).toBe(false);
});
