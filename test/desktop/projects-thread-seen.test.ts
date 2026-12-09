import { expect, test } from "bun:test";

import type { ProjectSummary } from "../../clients/ui/src/protocol/projects.ts";
import { markProjectSeen, markThreadSeen, threadIsUnread } from "../../clients/ui/src/projects/threadSeen.ts";

test("a project read hides its existing threads and later activity raises a dot", () => {
    const project = { id: "project-seen-test" } as ProjectSummary;
    const thread = "thread-seen-test";
    expect(threadIsUnread(thread, project.id, 10)).toBe(true);
    markProjectSeen(project, 20);
    expect(threadIsUnread(thread, project.id, 10)).toBe(false);
    expect(threadIsUnread(thread, project.id, 21)).toBe(true);
    markThreadSeen(thread, 22);
    expect(threadIsUnread(thread, project.id, 21)).toBe(false);
    expect(threadIsUnread(thread, project.id, 23)).toBe(true);
});
