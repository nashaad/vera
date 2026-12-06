import { expect, test } from "bun:test";

import { MAX_PROJECT_NAMES, ProjectNameCache } from "../../clients/ui/src/projects/names.ts";
import type { WorkRowFacts } from "../../clients/ui/src/protocol/client.ts";

function facts(name: string): WorkRowFacts {
    return { name, workspace: "/tmp/work", status: "idle", live: true, chat: false };
}

test("the name cache keeps the newest 100 sessions", () => {
    const cache = new ProjectNameCache();
    for (let index = 0; index < MAX_PROJECT_NAMES + 1; index += 1) cache.remember("project-1", `session-${index}`, facts(`Session ${index}`));
    expect(cache.size).toBe(MAX_PROJECT_NAMES);
    expect(cache.has("session-0")).toBe(false);
    expect(cache.has("session-1")).toBe(true);
    expect(cache.snapshot()["session-100"]?.name).toBe("Session 100");
});

test("collapsing a project drops only its cached names", () => {
    const cache = new ProjectNameCache();
    cache.remember("project-1", "session-1", facts("One"));
    cache.remember("project-2", "session-2", facts("Two"));
    expect(cache.dropProject("project-1")).toBe(true);
    expect(cache.has("session-1")).toBe(false);
    expect(cache.has("session-2")).toBe(true);
    expect(cache.dropProject("project-1")).toBe(false);
});
