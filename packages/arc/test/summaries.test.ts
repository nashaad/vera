import { expect, test } from "bun:test";
import { openArcStore } from "../src/index.ts";

function openStore() {
    return openArcStore({ path: ":memory:", account: "nash", place: "mbp" });
}

test("@core task, todo and ready pages omit bodies while get returns them", () => {
    const store = openStore();
    try {
        const body = "large body ".repeat(6000);
        let first = "";
        for (let i = 0; i < 200; i++) {
            const task = store.createTask({ title: `Task ${i}`, body, status: "ready" });
            if (i === 0) first = task.id;
        }
        const todo = store.createTodo({ title: "Todo", body });
        const tasks = store.listTasks({ kind: "task", limit: 200 });
        const ready = store.listReady({ limit: 200 });
        const todos = store.listTodos({ limit: 200 });
        expect(tasks.items).toHaveLength(200);
        expect(ready.items).toHaveLength(200);
        expect(todos.items).toHaveLength(1);
        for (const item of [...tasks.items, ...ready.items, ...todos.items]) {
            expect(item).not.toHaveProperty("body");
            expect(item).toHaveProperty("bodyVersion", 1);
        }
        expect(store.getTask(first)?.body).toBe(body);
        expect(store.getTodo(todo.id)?.body).toBe(body);
    } finally {
        store.close();
    }
});

test("@core project list briefs preserve Unicode and embedded NULs", () => {
    const store = openStore();
    try {
        const briefs = [
            "",
            "🦜".repeat(279),
            "🦜".repeat(280),
            "🦜".repeat(281),
            "\u0000" + "🦜".repeat(280),
            "🦜".repeat(279) + "\u0000" + "z".repeat(5000),
            "é".repeat(32768),
        ];
        for (let i = 0; i < briefs.length; i++) {
            store.createProject({ name: `Project ${i}`, brief: briefs[i] });
        }
        const page = store.listProjects({ limit: 200 });
        expect(page.items).toHaveLength(briefs.length + 1);
        expect(page.items.find(project => project.name === "Personal")?.brief).toBe("");
        for (let i = 0; i < briefs.length; i++) {
            const item = page.items.find(project => project.name === `Project ${i}`)!;
            const chars = Array.from(briefs[i]!);
            expect(item.brief).toBe(chars.slice(0, 280).join(""));
            expect(item.briefTruncated).toBe(chars.length > 280 ? true : undefined);
            expect(store.getProject(item.key)?.brief).toBe(briefs[i]);
        }
    } finally {
        store.close();
    }
});
