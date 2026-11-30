import { expect, test } from "bun:test";
import { openArcStore } from "../src/index.ts";

for (const scenario of ["ambiguous", "digits"]) test(`epic error: ${scenario}`, () => {
    const store = openArcStore({ path: ":memory:", account: "bird", place: "ship" });
    try {
        const first = store.createProject({ name: "First" });
        const second = store.createProject({ name: "Second" });
        const firstEpic = store.createEpic({ project: first.key, name: "Shared" });
        const secondEpic = store.createEpic({ project: second.key, name: "Shared" });
        if (scenario === "ambiguous") expect(() => store.getEpic("Shared")).toThrow(`Epic name is ambiguous: ${firstEpic.key} (First), ${secondEpic.key} (Second). Pass the epic's number.`);
        if (scenario === "digits") expect(() => store.createTask({ title: "Task", epic: "1" })).toThrow("Epic not found by name: 1. For epic number 1, pass a number.");
        expect(() => store.createTask({ title: "Task", epic: "absent" })).toThrow("Epic not found: absent");
        expect(store.getEpic(1)?.name).toBe("Shared");
        const named = store.createEpic({ project: first.key, name: "123" });
        expect(store.getEpic("123")?.key).toBe(named.key);
    } finally {
        store.close();
    }
});
