import { expect, test } from "bun:test";
import { assessFacts } from "../../src/health/facts.ts";
import { factsText } from "../../src/health/evidence-facts.ts";
import type { HealthRankedChain } from "../../src/health/types.ts";
import { healthInput, task, waitsOn } from "./helpers.ts";

// Each pair `[later, earlier]` says `later` waits on `earlier`.
function ranked(pairs: [string, string][], extraIds: string[] = []): HealthRankedChain[] {
    const ids = [...new Set([...pairs.flat(), ...extraIds])].sort();
    const tasks = ids.map(id => task(id, { waitsOn: pairs.filter(([later]) => later === id).map(([, earlier]) => waitsOn(earlier)) }));
    return assessFacts(healthInput(tasks)).rankedChains;
}

function padded(prefix: string, number: number): string {
    return `${prefix}${String(number).padStart(3, "0")}`;
}

test("@core a straight chain ranks its first task with every task behind it", () => {
    expect(ranked([["mbp-2", "mbp-1"], ["mbp-3", "mbp-2"]])).toEqual([
        { tasks: ["mbp-1", "mbp-2", "mbp-3"], others: [], waiting: 2 },
    ]);
});

test("@core a fan ranks its one task, takes the lowest waiter onto the path and lists the rest as others", () => {
    expect(ranked([["mbp-2", "mbp-1"], ["mbp-3", "mbp-1"], ["mbp-4", "mbp-1"]])).toEqual([
        { tasks: ["mbp-1", "mbp-2"], others: ["mbp-3", "mbp-4"], waiting: 3 },
    ]);
});

test("two direct waiters with nothing deeper make a chain, and one waiter does not", () => {
    expect(ranked([["mbp-2", "mbp-1"], ["mbp-3", "mbp-1"]])).toEqual([
        { tasks: ["mbp-1", "mbp-2"], others: ["mbp-3"], waiting: 2 },
    ]);
    expect(ranked([["mbp-2", "mbp-1"]])).toEqual([]);
});

test("a diamond counts the shared end once and puts the longer side on the path", () => {
    expect(ranked([["mbp-70", "mbp-71"], ["mbp-70", "mbp-72"], ["mbp-71", "mbp-73"], ["mbp-72", "mbp-73"]])).toEqual([
        { tasks: ["mbp-73", "mbp-71", "mbp-70"], others: ["mbp-72"], waiting: 3 },
    ]);
});

test("two starts sharing an end are both listed, the longer path first", () => {
    const pairs: [string, string][] = [["mbp-2", "mbp-1"], ["mbp-5", "mbp-2"], ["mbp-5", "mbp-4"], ["mbp-6", "mbp-4"]];
    expect(ranked(pairs)).toEqual([
        { tasks: ["mbp-1", "mbp-2", "mbp-5"], others: [], waiting: 2 },
        { tasks: ["mbp-4", "mbp-5"], others: ["mbp-6"], waiting: 2 },
    ]);
});

test("a start whose waiters include a loop counts the loop, but the path stops before it", () => {
    const pairs: [string, string][] = [["mbp-2", "mbp-1"], ["mbp-2", "mbp-3"], ["mbp-3", "mbp-2"]];
    expect(ranked(pairs)).toEqual([
        { tasks: ["mbp-1"], others: ["mbp-2", "mbp-3"], waiting: 2 },
    ]);
});

test("tasks inside a loop are never a start", () => {
    const pairs: [string, string][] = [["mbp-1", "mbp-2"], ["mbp-2", "mbp-1"], ["mbp-3", "mbp-1"], ["mbp-4", "mbp-1"]];
    expect(ranked(pairs)).toEqual([]);
});

test("equal waiting and path length rank by task number", () => {
    const pairs: [string, string][] = [["mbp-6", "mbp-5"], ["mbp-7", "mbp-5"], ["mbp-8", "mbp-2"], ["mbp-9", "mbp-2"]];
    expect(ranked(pairs).map(entry => entry.tasks[0])).toEqual(["mbp-2", "mbp-5"]);
});

test("a path longer than 50 is cut to 50, and nothing is listed as others", () => {
    const pairs: [string, string][] = [];
    for (let number = 2; number <= 60; number++) pairs.push([padded("mbp-", number), padded("mbp-", number - 1)]);
    const [entry] = ranked(pairs);
    expect(entry?.tasks).toHaveLength(50);
    expect(entry?.tasks[0]).toBe("mbp-001");
    expect(entry?.waiting).toBe(59);
    expect(entry?.others).toEqual([]);
});

test("others is capped at 20 in task-number order", () => {
    const pairs: [string, string][] = [];
    for (let number = 2; number <= 31; number++) pairs.push([padded("mbp-", number), padded("mbp-", 1)]);
    const [entry] = ranked(pairs);
    expect(entry?.tasks).toEqual(["mbp-001", "mbp-002"]);
    expect(entry?.others).toHaveLength(20);
    expect(entry?.others[0]).toBe("mbp-003");
    expect(entry?.waiting).toBe(30);
});

test("the list holds at most 50 starts", () => {
    const pairs: [string, string][] = [];
    for (let start = 0; start < 60; start++) {
        const first = start * 3 + 1;
        pairs.push([padded("mbp-", first + 1), padded("mbp-", first)], [padded("mbp-", first + 2), padded("mbp-", first)]);
    }
    expect(ranked(pairs)).toHaveLength(50);
});

test("a 5,000 task chain finishes without exhausting the stack", () => {
    const pairs: [string, string][] = [];
    for (let number = 2; number <= 5000; number++) pairs.push([padded("mbp-", number), padded("mbp-", number - 1)]);
    const [entry] = ranked(pairs);
    expect(entry?.tasks).toHaveLength(50);
    expect(entry?.waiting).toBe(4999);
});

test("facts.chains and the recorded chain evidence stay as they were when ranked chains exist", () => {
    const facts = assessFacts(
        healthInput([
            task("mbp-1"),
            task("mbp-2", { waitsOn: [waitsOn("mbp-1")] }),
            task("mbp-3", { waitsOn: [waitsOn("mbp-2")] }),
            task("mbp-4", { waitsOn: [waitsOn("mbp-1")] }),
        ]),
    );
    expect(facts.rankedChains.length).toBeGreaterThan(0);
    expect(facts.chains).toEqual([{ tasks: ["mbp-1", "mbp-2", "mbp-3"] }]);
    expect(factsText(facts, 100_000)).toEqual(factsText({ ...facts, rankedChains: [] }, 100_000));
});
