import { expect, test } from "bun:test";

import { projectListBounds } from "../../clients/ui/src/pages/arc/ProjectResults.tsx";

const space = 4;

test("a long project list leaves room for Epics", () => {
    expect(projectListBounds({ content: 900, shared: 700, shown: 212, space })).toEqual({ min: 96, max: 508 });
});

test("the list never grows past its last row", () => {
    expect(projectListBounds({ content: 300, shared: 700, shown: 212, space })).toEqual({ min: 96, max: 300 });
});

test("a list shorter than the minimum has nothing to resize", () => {
    expect(projectListBounds({ content: 60, shared: 700, shown: 60, space })).toEqual({ min: 60, max: 60 });
});

test("a short window keeps the minimum height", () => {
    expect(projectListBounds({ content: 900, shared: 200, shown: 90, space })).toEqual({ min: 96, max: 96 });
});
