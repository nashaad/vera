import { expect, test } from "bun:test";

import { lastAssessmentLine, leftOutText } from "../../clients/ui/src/pages/arc/home/assessment-summary.ts";
import { report, sources } from "./arc-home-fixtures.ts";

const NONE_OMITTED = { openTasks: 0, finishedTasks: 0, bodies: 0, shortenedBodies: 0, shortenedNotes: [], omittedNotes: [] };

test("last assessment says how many open tasks and no notes were read", () => {
    const line = lastAssessmentLine(report({ model: "gpt-5.6-luna", sources: sources({ openTasks: 34, notes: [] }) }));
    expect(line).toBe("Last assessment: read 34 open tasks and no notes, with gpt-5.6-luna.");
});

test("last assessment names each note read, in order", () => {
    const notes = [{ id: "notes/a.md", title: "Launch plan" }, { id: "notes/b.md", title: "Pricing" }];
    const line = lastAssessmentLine(report({ model: "gpt-5.6-luna", sources: sources({ openTasks: 34, notes }) }));
    expect(line).toBe("Last assessment: read 34 open tasks and 2 notes (Launch plan, Pricing), with gpt-5.6-luna.");
});

test("last assessment uses singular forms for one task and one note", () => {
    const notes = [{ id: "notes/a.md", title: "Launch plan" }];
    const line = lastAssessmentLine(report({ model: "gpt-5.6-luna", sources: sources({ openTasks: 1, notes }) }));
    expect(line).toBe("Last assessment: read 1 open task and 1 note (Launch plan), with gpt-5.6-luna.");
});

test("last assessment shows a note without a title as Untitled note", () => {
    const line = lastAssessmentLine(report({ model: "m", sources: sources({ openTasks: 2, notes: [{ id: "notes/x.md", title: "" }] }) }));
    expect(line).toBe("Last assessment: read 2 open tasks and 1 note (Untitled note), with m.");
});

test("last assessment shows a vendor/name model by its name only", () => {
    expect(lastAssessmentLine(report({ model: "openai/gpt-5.6-luna", sources: sources({ openTasks: 1 }) }))).toMatch(/, with gpt-5\.6-luna\.$/);
    expect(lastAssessmentLine(report({ model: "a/b/c-model", sources: sources({ openTasks: 1 }) }))).toMatch(/, with c-model\.$/);
});

test("left-out text is empty when nothing was left out", () => {
    expect(leftOutText(sources({ omitted: NONE_OMITTED }))).toBe("");
});

test("left-out text joins the left-out sentences into one paragraph", () => {
    const text = leftOutText(sources({ omitted: { ...NONE_OMITTED, openTasks: 10, finishedTasks: 1 } }));
    expect(text).toBe("10 open tasks left out. 1 finished task left out.");
});
