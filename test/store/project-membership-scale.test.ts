import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ProjectStore } from "../../extensions/projects/store.ts";

test("@scale membership lookup at the 1,000 project cap", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-project-membership-scale-"));
    try {
        const store = new ProjectStore(root);
        for (let index = 0; index < 1_000; index += 1) {
            const { id } = store.create({ title: `Project ${index}` });
            store.addSession({ projectId: id, sessionId: `session-${index}`, role: "coordinator" });
        }

        const cold = new ProjectStore(root);
        const coldStarted = performance.now();
        expect(cold.forSession("session-500").project?.id).toBeDefined();
        const coldMs = performance.now() - coldStarted;

        const warm = new ProjectStore(root);
        expect(warm.forSession("session-500").project?.id).toBeDefined();
        const warmStarted = performance.now();
        for (let index = 0; index < 1_000; index += 1) {
            expect(warm.forSession(`session-${index}`).project?.id).toBeDefined();
        }
        const warmMs = performance.now() - warmStarted;

        const absentStarted = performance.now();
        for (let index = 0; index < 100; index += 1) {
            expect(warm.forSession(`absent-${index}`).project).toBeNull();
        }
        const absentMs = performance.now() - absentStarted;
        const projectId = warm.forSession("session-0").project?.id;
        expect(projectId).toBeDefined();
        warm.addSession({ projectId: projectId!, sessionId: "absent-0", role: "coordinator" });
        expect(warm.forSession("absent-0").project?.id).toBe(projectId);

        console.log(JSON.stringify({
            projects: 1_000,
            coldForSessionMs: Math.round(coldMs * 100) / 100,
            warmForSession1000Ms: Math.round(warmMs * 100) / 100,
            warmForSessionEachMs: Math.round((warmMs / 1_000) * 1000) / 1000,
            nonMemberLookups100Ms: Math.round(absentMs * 100) / 100,
            nonMemberLookupEachMs: Math.round((absentMs / 100) * 1000) / 1000,
        }));
        expect(coldMs).toBeLessThan(250);
        expect(warmMs).toBeLessThan(250);
        expect(absentMs).toBeLessThan(100);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
}, 180_000);
