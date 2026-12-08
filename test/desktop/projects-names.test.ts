import { expect, test } from "bun:test";

import { ProjectNameCache } from "../../clients/ui/src/projects/names.ts";
import type { WorkRowFacts } from "../../clients/ui/src/protocol/client.ts";

function facts(name: string): WorkRowFacts {
    return { name, workspace: "/tmp/work", status: "idle", live: true, chat: false };
}

test("the name cache keeps every name on screen without a count cap", () => {
    const cache = new ProjectNameCache();
    const visible = new Set<string>();
    for (let project = 0; project < 11; project += 1) {
        for (let index = 0; index < 100; index += 1) {
            const id = `session-${project}-${index}`;
            visible.add(id);
            expect(cache.claim(`project-${project}`, id)).toBe(true);
            cache.remember(`project-${project}`, id, facts(`Session ${id}`));
        }
    }
    expect(cache.size).toBe(1_100);
    expect(cache.retain(visible)).toBe(false);
    expect(cache.size).toBe(1_100);
});

test("an unresolved id is claimed once until its project is released or reloads", () => {
    const cache = new ProjectNameCache();
    expect(cache.claim("project-1", "session-1")).toBe(true);
    expect(cache.claim("project-1", "session-1")).toBe(false);

    expect(cache.retain(new Set(["session-1"]))).toBe(false);
    expect(cache.claim("project-1", "session-1")).toBe(false);

    expect(cache.retryUnresolved()).toBe(true);
    expect(cache.claim("project-1", "session-1")).toBe(true);

    expect(cache.retain(new Set())).toBe(true);
    expect(cache.claim("project-1", "session-1")).toBe(true);
});

test("retain releases names and attempts for projects that leave the screen", () => {
    const cache = new ProjectNameCache();
    cache.remember("project-1", "session-1", facts("One"));
    cache.claim("project-1", "session-2");
    cache.remember("project-2", "session-3", facts("Three"));

    expect(cache.retain(new Set(["session-3"]))).toBe(true);
    expect(cache.size).toBe(1);
    expect(cache.has("session-1")).toBe(false);
    expect(cache.has("session-3")).toBe(true);
    expect(cache.claim("project-1", "session-2")).toBe(true);
});
