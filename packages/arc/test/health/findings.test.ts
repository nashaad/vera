import { expect, test } from "bun:test";
import { assessFacts } from "../../src/health/facts.ts";
import { healthInput, task, waitsOn } from "./helpers.ts";

test("@core concentration reports the shared prerequisite once, furthest upstream", () => {
    const facts = assessFacts(
        healthInput([
            task("mbp-1", { priority: 1, waitsOn: [waitsOn("mbp-11")] }),
            task("mbp-2", { priority: 1, waitsOn: [waitsOn("mbp-11")] }),
            task("mbp-11", { priority: 3, waitsOn: [waitsOn("mbp-10")] }),
            task("mbp-10", { priority: 1 }),
        ]),
    );
    expect(facts.findings.filter(finding => finding.kind === "concentration")).toEqual([
        { kind: "concentration", prerequisite: "mbp-10", waiting: ["mbp-1", "mbp-2"] },
    ]);
});

test("concentration needs two P1 waiters, reached directly or through another task", () => {
    const single = assessFacts(
        healthInput([task("mbp-1", { priority: 1, waitsOn: [waitsOn("mbp-10")] }), task("mbp-10", { priority: 1 })]),
    );
    expect(single.findings).toEqual([]);
    const through = assessFacts(
        healthInput([
            task("mbp-1", { priority: 1, waitsOn: [waitsOn("mbp-5")] }),
            task("mbp-2", { priority: 1, waitsOn: [waitsOn("mbp-6")] }),
            task("mbp-5", { priority: 3, waitsOn: [waitsOn("mbp-10")] }),
            task("mbp-6", { priority: 3, waitsOn: [waitsOn("mbp-10")] }),
            task("mbp-10", { priority: 1 }),
        ]),
    );
    expect(through.findings.filter(finding => finding.kind === "concentration")).toEqual([
        { kind: "concentration", prerequisite: "mbp-10", waiting: ["mbp-1", "mbp-2"] },
    ]);
});

test("inversion lists the higher-rated tasks waiting on a lower-rated prerequisite", () => {
    const facts = assessFacts(
        healthInput([
            task("mbp-1", { priority: 1, waitsOn: [waitsOn("mbp-6")] }),
            task("mbp-6", { priority: 3, waitsOn: [waitsOn("mbp-5")] }),
            task("mbp-5", { priority: 0 }),
            task("mbp-7", { priority: 2, waitsOn: [waitsOn("mbp-5")] }),
        ]),
    );
    expect(facts.findings).toEqual([
        { kind: "inversion", prerequisite: "mbp-5", waiting: ["mbp-1", "mbp-7"] },
        { kind: "inversion", prerequisite: "mbp-6", waiting: ["mbp-1"] },
    ]);
});

test("a P2 task does not invert onto a P2 prerequisite", () => {
    const facts = assessFacts(
        healthInput([task("mbp-1", { priority: 2, waitsOn: [waitsOn("mbp-2")] }), task("mbp-2", { priority: 2 })]),
    );
    expect(facts.findings).toEqual([]);
});

test("cycle reports a loop once from its lowest id, and a chain off it is not a chain", () => {
    const facts = assessFacts(
        healthInput([
            task("mbp-30", { waitsOn: [waitsOn("mbp-31")] }),
            task("mbp-31", { waitsOn: [waitsOn("mbp-30")] }),
            task("mbp-32", { waitsOn: [waitsOn("mbp-30")] }),
            task("mbp-33", { waitsOn: [waitsOn("mbp-32")] }),
        ]),
    );
    expect(facts.findings).toEqual([{ kind: "cycle", tasks: ["mbp-30", "mbp-31"], groupSize: 2 }]);
    expect(facts.chains).toEqual([]);
});

test("a group where every task waits on every other gives one finding", () => {
    const ids = Array.from({ length: 40 }, (_, index) => `mbp-${100 + index}`);
    const tangle = ids.map(id => task(id, { waitsOn: ids.filter(other => other !== id).map(other => waitsOn(other)) }));
    expect(assessFacts(healthInput(tangle)).findings).toEqual([
        { kind: "cycle", tasks: ["mbp-100", "mbp-101"], groupSize: 40 },
    ]);
});

test("a longer loop is listed in waiting order", () => {
    const facts = assessFacts(
        healthInput([
            task("mbp-1", { waitsOn: [waitsOn("mbp-3")] }),
            task("mbp-3", { waitsOn: [waitsOn("mbp-2")] }),
            task("mbp-2", { waitsOn: [waitsOn("mbp-1")] }),
        ]),
    );
    expect(facts.findings).toEqual([{ kind: "cycle", tasks: ["mbp-1", "mbp-3", "mbp-2"], groupSize: 3 }]);
});

test("stuck reports failed and archived prerequisites, but not done or archived-done ones", () => {
    const facts = assessFacts(
        healthInput([
            task("mbp-50", {
                status: "in_progress",
                waitsOn: [waitsOn("mbp-51", { archived: true }), waitsOn("mbp-54", { status: "done", archived: true })],
            }),
            task("mbp-52", { waitsOn: [waitsOn("mbp-53", { status: "failed" })] }),
        ]),
    );
    expect(facts.findings).toEqual([
        { kind: "stuck", task: "mbp-50", waitsOn: "mbp-51", reason: "archived" },
        { kind: "stuck", task: "mbp-52", waitsOn: "mbp-53", reason: "failed" },
    ]);
    expect(facts.outside).toEqual([]);
});

test("queueOrder flags a queued task waiting on a task queued later or not queued", () => {
    const facts = assessFacts(
        healthInput([
            task("mbp-60", { queuePosition: 1, waitsOn: [waitsOn("mbp-61")] }),
            task("mbp-61", { queuePosition: 2 }),
            task("mbp-62", { queuePosition: 1, waitsOn: [waitsOn("mbp-63")] }),
            task("mbp-63"),
            task("mbp-64", { queuePosition: 2, waitsOn: [waitsOn("mbp-65")] }),
            task("mbp-65", { queuePosition: 1 }),
        ]),
    );
    expect(facts.findings).toEqual([
        { kind: "queueOrder", task: "mbp-60", prerequisite: "mbp-61", reason: "queuedLater" },
        { kind: "queueOrder", task: "mbp-62", prerequisite: "mbp-63", reason: "notQueued" },
    ]);
});

test("queueOrder skips a prerequisite that is in progress or in review", () => {
    const facts = assessFacts(
        healthInput([
            task("mbp-66", { queuePosition: 1, waitsOn: [waitsOn("mbp-67", { status: "in_progress" }), waitsOn("mbp-68", { status: "review" })] }),
            task("mbp-67", { status: "in_progress" }),
            task("mbp-68", { status: "review", queuePosition: 2 }),
        ]),
    );
    expect(facts.findings).toEqual([]);
});

test("findings sort by best priority involved, then kind, then id", () => {
    const facts = assessFacts(
        healthInput([
            task("mbp-70", { status: "in_progress", priority: 4, waitsOn: [waitsOn("mbp-71", { archived: true })] }),
            task("mbp-72", { priority: 1, queuePosition: 1, waitsOn: [waitsOn("mbp-73")] }),
            task("mbp-73", { priority: 4 }),
            task("mbp-74", { priority: 1, waitsOn: [waitsOn("mbp-75", { status: "failed" })] }),
        ]),
    );
    expect(facts.findings).toEqual([
        { kind: "inversion", prerequisite: "mbp-73", waiting: ["mbp-72"] },
        { kind: "queueOrder", task: "mbp-72", prerequisite: "mbp-73", reason: "notQueued" },
        { kind: "stuck", task: "mbp-74", waitsOn: "mbp-75", reason: "failed" },
        { kind: "stuck", task: "mbp-70", waitsOn: "mbp-71", reason: "archived" },
    ]);
});
