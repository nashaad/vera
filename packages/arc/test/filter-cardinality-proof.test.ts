import { expect, setSystemTime, test } from "bun:test";
import { openArcStore } from "../src/index.ts";
import type { ArcTaskSummary, Page, TaskListOptions, TaskListOrder } from "../src/types.ts";

const orders: TaskListOrder[] = ["recently_updated", "newest", "oldest", "priority", "due"];
const baseTime = Date.parse("2020-01-01T00:00:00.000Z");

function createdTime(index: number): number {
    return baseTime + ((index * 73 + 11) % 23) * 86_400_000;
}

function updatedTime(index: number): number {
    return baseTime + (40 + (index * 17 + 7) % 11) * 86_400_000;
}

function sorted(rows: ArcTaskSummary[], order: TaskListOrder): ArcTaskSummary[] {
    const compareText = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;
    return [...rows].sort((left, right) => {
        if (order === "priority") {
            return (left.priority || 6) - (right.priority || 6)
                || compareText(left.createdAt, right.createdAt) || left.number - right.number;
        }
        if (order === "due") {
            if (left.dueAt === null && right.dueAt !== null) return 1;
            if (left.dueAt !== null && right.dueAt === null) return -1;
            return compareText(left.dueAt ?? "", right.dueAt ?? "") || left.number - right.number;
        }
        const direction = order === "oldest" ? 1 : -1;
        const leftDate = order === "recently_updated" ? left.updatedAt : left.createdAt;
        const rightDate = order === "recently_updated" ? right.updatedAt : right.createdAt;
        return direction * (compareText(leftDate, rightDate) || left.number - right.number);
    });
}

function collect(list: (cursor: string | null) => Page<ArcTaskSummary>): ArcTaskSummary[] {
    const rows: ArcTaskSummary[] = [];
    let cursor: string | null = null;
    do {
        const page = list(cursor);
        rows.push(...page.items);
        cursor = page.nextCursor;
        if (rows.length > 1500) throw new Error("Repeated page");
    } while (cursor);
    return rows;
}

interface FilterCase {
    name: string;
    options: TaskListOptions;
    match: (row: ArcTaskSummary) => boolean;
    count: number;
}

test("@core filter pages match in-memory selection across cardinalities", () => {
    setSystemTime(baseTime);
    const store = openArcStore({ path: ":memory:", account: "crow", place: "ship" });
    try {
        const authors = new Set<string>();
        const all: ArcTaskSummary[] = [];
        for (let i = 0; i < 1205; i++) {
            const group = i < 4 ? "few" : i < 60 ? "sixty" : i < 200 ? "twohundred" : i < 1000 ? "thousand" : "many";
            setSystemTime(createdTime(i));
            let task = store.createTask({
                title: `sail ${group} ${i < 60 ? "marksixty" : ""} ${i < 200 ? "marktwohundred" : ""} ${i < 500 ? "markfivehundredexact" : ""} ${i < 501 ? "markfivehundredone" : ""} ${i < 502 ? "markfivehundredtwo" : ""} ${i < 1000 ? "markthousand" : ""} ${i}`,
                status: i < 1000 ? "in_progress" : i < 1100 ? "done" : "ready",
                priority: i % 6,
                dueAt: i < 200 ? (i % 2 ? "2021-01-01T00:00:00.000Z" : "2022-01-01T00:00:00.000Z")
                    : i % 2 ? null : "2030-01-01T00:00:00.000Z",
            }, i < 60 ? undefined : { author: { kind: "session", sessionId: "seed" } });
            if (i < 60) authors.add(task.id);
            if (i % 5 === 0) {
                setSystemTime(updatedTime(i));
                task = store.updateTask(task.id, { title: `${task.title} revised` });
            }
            all.push(task);
        }
        setSystemTime(Date.parse("2026-01-01T00:00:00.000Z"));
        const cases: FilterCase[] = [
            { name: "search none", options: { q: "absent" }, match: () => false, count: 0 },
            { name: "search few", options: { q: "few" }, match: row => row.title.includes("few"), count: 4 },
            { name: "search 60", options: { q: "marksixty" }, match: row => row.title.includes("marksixty"), count: 60 },
            { name: "search 200", options: { q: "marktwohundred" }, match: row => row.title.includes("marktwohundred"), count: 200 },
            { name: "search 500", options: { q: "markfivehundredexact" }, match: row => row.title.includes("markfivehundredexact"), count: 500 },
            { name: "search 501", options: { q: "markfivehundredone" }, match: row => row.title.includes("markfivehundredone"), count: 501 },
            { name: "search 502", options: { q: "markfivehundredtwo" }, match: row => row.title.includes("markfivehundredtwo"), count: 502 },
            { name: "search 1000", options: { q: "markthousand" }, match: row => row.title.includes("markthousand"), count: 1000 },
            { name: "search many", options: { q: "sail" }, match: row => row.title.includes("sail"), count: 1205 },
            { name: "stale", options: { staleAfterMs: 1000 }, match: row => row.status === "in_progress", count: 1000 },
            { name: "stale none", options: { staleAfterMs: Number.MAX_SAFE_INTEGER }, match: () => false, count: 0 },
            { name: "overdue", options: { overdue: true }, match: row => row.dueAt !== null && row.dueAt < "2026-01-01T00:00:00.000Z" && row.status !== "done", count: 200 },
            { name: "open", options: { openOnly: true }, match: row => row.status !== "done" && row.status !== "failed", count: 1105 },
            { name: "author", options: { createdByMe: true }, match: row => authors.has(row.id), count: 60 },
            { name: "stale and overdue", options: { staleAfterMs: 1000, overdue: true }, match: row => row.status === "in_progress" && row.dueAt !== null && row.dueAt < "2026-01-01T00:00:00.000Z", count: 200 },
        ];
        for (let priority = 1; priority <= 5; priority++) {
            cases.push({ name: `priority ${priority}`, options: { maxPriority: priority }, match: row => row.priority > 0 && row.priority <= priority, count: Array.from({ length: 1205 }, (_, i) => i % 6).filter(value => value > 0 && value <= priority).length });
        }
        expect(all).toHaveLength(1205);
        for (const order of orders) {
            const ordered = sorted(all, order);
            for (const entry of cases) {
                const expected = ordered.filter(entry.match).map(row => row.id);
                expect(expected, `${entry.name} fixture`).toHaveLength(entry.count);
                const limits = entry.count >= 500 && entry.count <= 502 ? [73, 100] : [73];
                for (const limit of limits) {
                    const actual = collect(cursor => store.listTasks({ ...entry.options, order, limit, cursor }));
                    expect(actual.map(row => row.id), `${entry.name} ${order} limit ${limit}`).toEqual(expected);
                }
            }
        }
    } finally {
        store.close();
        setSystemTime();
    }
}, 120000);

test("@core created-by-me pages cover no, few and many authors", () => {
    for (const count of [0, 4, 205]) {
        setSystemTime(baseTime);
        const store = openArcStore({ path: ":memory:", account: "crow", place: "ship" });
        try {
            const authors = new Set<string>();
            const all: ArcTaskSummary[] = [];
            for (let i = 0; i < 205; i++) {
                setSystemTime(createdTime(i));
                let task = store.createTask({ title: `task ${i}`, priority: i % 6,
                    dueAt: i % 3 === 0 ? null : i % 3 === 1 ? "2021-01-01T00:00:00.000Z" : "2030-01-01T00:00:00.000Z" }, i < count
                    ? undefined
                    : { author: { kind: "session", sessionId: "seed" } });
                if (i < count) authors.add(task.id);
                if (i % 5 === 0) {
                    setSystemTime(updatedTime(i));
                    task = store.updateTask(task.id, { title: `${task.title} revised` });
                }
                all.push(task);
            }
            setSystemTime(Date.parse("2026-01-01T00:00:00.000Z"));
            for (const order of orders) {
                const expected = sorted(all, order).filter(row => authors.has(row.id)).map(row => row.id);
                const actual = collect(cursor => store.listTasks({ createdByMe: true, order, limit: 19, cursor }));
                expect(expected).toHaveLength(count);
                expect(actual.map(row => row.id), `${count} authors ${order}`).toEqual(expected);
            }
        } finally {
            store.close();
            setSystemTime();
        }
    }
}, 120000);
