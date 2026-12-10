import { expect, test } from "bun:test";

import { projectReportCarried } from "../../src/host/pool/routing.ts";

const valid = {
    projectId: "proj-1",
    coordinatorId: "coordinator-1",
    threadId: "thread-1",
    reportedAt: 1_765_000_000_000,
};

test("@core a report-carried request with valid ids and times is accepted", () => {
    expect(projectReportCarried(valid)).toEqual(valid);
    expect(projectReportCarried({ ...valid, addedAt: 1_764_000_000_000 }))
        .toEqual({ ...valid, addedAt: 1_764_000_000_000 });
});

test("@core a malformed report-carried request is refused", () => {
    const farFuture = Date.now() + 2 * 24 * 60 * 60 * 1000;
    expect(projectReportCarried(null)).toBeUndefined();
    expect(projectReportCarried([])).toBeUndefined();
    expect(projectReportCarried("report")).toBeUndefined();
    expect(projectReportCarried({ ...valid, projectId: "__proto__" })).toBeUndefined();
    expect(projectReportCarried({ ...valid, coordinatorId: "../escape" })).toBeUndefined();
    expect(projectReportCarried({ ...valid, threadId: "thread 1" })).toBeUndefined();
    expect(projectReportCarried({ ...valid, threadId: "" })).toBeUndefined();
    expect(projectReportCarried({ ...valid, threadId: "t".repeat(257) })).toBeUndefined();
    expect(projectReportCarried({ ...valid, reportedAt: 0 })).toBeUndefined();
    expect(projectReportCarried({ ...valid, reportedAt: -1 })).toBeUndefined();
    expect(projectReportCarried({ ...valid, reportedAt: farFuture })).toBeUndefined();
    expect(projectReportCarried({ ...valid, reportedAt: "1765000000000" })).toBeUndefined();
    expect(projectReportCarried({ ...valid, reportedAt: Number.NaN })).toBeUndefined();
    expect(projectReportCarried({ ...valid, addedAt: farFuture })).toBeUndefined();
    expect(projectReportCarried({ ...valid, addedAt: "__proto__" })).toBeUndefined();
});
