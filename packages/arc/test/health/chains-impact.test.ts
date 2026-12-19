import { expect, test } from "bun:test";
import { assessFacts } from "../../src/health/facts.ts";
import { healthInput, task, waitsOn } from "./helpers.ts";

test("@core chain follows recorded waits-on links, first to do first", () => {
    const facts = assessFacts(
        healthInput([
            task("mbp-393", { waitsOn: [waitsOn("mbp-392")] }),
            task("mbp-392", { waitsOn: [waitsOn("mbp-340")] }),
            task("mbp-340"),
        ]),
    );
    expect(facts.chains).toEqual([{ tasks: ["mbp-340", "mbp-392", "mbp-393"] }]);
    expect(facts.impact).toEqual([
        { id: "mbp-340", direct: 1, total: 2, urgent: 0 },
        { id: "mbp-392", direct: 1, total: 1, urgent: 0 },
    ]);
});

test("chains need three open tasks; a two-task link is not a chain", () => {
    const facts = assessFacts(healthInput([task("mbp-1", { waitsOn: [waitsOn("mbp-2")] }), task("mbp-2")]));
    expect(facts.chains).toEqual([]);
});

test("a diamond counts the shared prerequisite once and gives one chain to the end task", () => {
    const facts = assessFacts(
        healthInput([
            task("mbp-70", { priority: 1, waitsOn: [waitsOn("mbp-71"), waitsOn("mbp-72")] }),
            task("mbp-71", { waitsOn: [waitsOn("mbp-73")] }),
            task("mbp-72", { waitsOn: [waitsOn("mbp-73")] }),
            task("mbp-73"),
        ]),
    );
    expect(facts.impact).toEqual([
        { id: "mbp-73", direct: 2, total: 3, urgent: 1 },
        { id: "mbp-71", direct: 1, total: 1, urgent: 1 },
        { id: "mbp-72", direct: 1, total: 1, urgent: 1 },
    ]);
    expect(facts.chains).toEqual([{ tasks: ["mbp-73", "mbp-71", "mbp-70"] }]);
});

test("impact sorts by urgent, then total, then id", () => {
    const facts = assessFacts(
        healthInput([
            task("mbp-1", { priority: 2, waitsOn: [waitsOn("mbp-9")] }),
            task("mbp-2", { priority: 3, waitsOn: [waitsOn("mbp-8")] }),
            task("mbp-3", { priority: 3, waitsOn: [waitsOn("mbp-2")] }),
            task("mbp-4", { priority: 3, waitsOn: [waitsOn("mbp-2")] }),
            task("mbp-8"),
            task("mbp-9"),
        ]),
    );
    expect(facts.impact.map(row => row.id)).toEqual(["mbp-9", "mbp-8", "mbp-2"]);
    expect(facts.impact[1]).toEqual({ id: "mbp-8", direct: 1, total: 3, urgent: 0 });
    expect(facts.impact[2]).toEqual({ id: "mbp-2", direct: 2, total: 2, urgent: 0 });
});
