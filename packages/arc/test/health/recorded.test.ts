import { expect, test } from "bun:test";
import type { HealthTaskSource } from "../../src/health/gather.ts";
import { readRecordedDependencies, recordedDependencies } from "../../src/health/recorded.ts";
import type { TaskDetailListOptions } from "../../src/types.ts";
import { detail, task, waitsOn } from "./helpers.ts";

test("@core recorded dependencies rank the chains and title the tasks on their paths", () => {
    const found = recordedDependencies([
        task("mbp-1"),
        task("mbp-2", { waitsOn: [waitsOn("mbp-1")] }),
        task("mbp-3", { waitsOn: [waitsOn("mbp-1")] }),
        task("mbp-4"),
    ]);
    expect(found).toEqual({
        chains: [{ tasks: ["mbp-1", "mbp-2"], others: ["mbp-3"], waiting: 2 }],
        outside: [],
        tasks: [{ taskId: "mbp-1", title: "Title mbp-1" }, { taskId: "mbp-2", title: "Title mbp-2" }],
    });
});

test("@core recorded dependencies list open work that is not an open task", () => {
    const found = recordedDependencies([
        task("mbp-1", { waitsOn: [waitsOn("mbp-9"), waitsOn("mbp-8", { status: "done" })] }),
        task("mbp-2", { waitsOn: [waitsOn("mbp-9")] }),
    ]);
    expect(found.outside).toEqual([{ id: "mbp-9", waiting: ["mbp-1", "mbp-2"] }]);
    expect(found.chains).toEqual([]);
});

test("@core recorded dependencies leave a loop out of the chains", () => {
    const found = recordedDependencies([
        task("mbp-1", { waitsOn: [waitsOn("mbp-2")] }),
        task("mbp-2", { waitsOn: [waitsOn("mbp-1")] }),
        task("mbp-3", { waitsOn: [waitsOn("mbp-1")] }),
    ]);
    expect(found.chains).toEqual([]);
});

test("@core recorded dependencies read every page of open tasks and nothing else", async () => {
    const rows = Array.from({ length: 250 }, (_, index) => detail(index + 1, {
        waitsOn: index === 0 ? [] : [{ id: "mbp-1", status: "ready", archived: false }],
    }));
    const calls: TaskDetailListOptions[] = [];
    const source: HealthTaskSource = {
        listTaskDetails(options) {
            calls.push(options);
            const start = Number(options.cursor ?? 0);
            const end = Math.min(rows.length, start + options.limit!);
            return { items: rows.slice(start, end), nextCursor: end < rows.length ? String(end) : null };
        },
    };
    const found = await readRecordedDependencies(source);
    expect(found.chains.map(chain => chain.waiting)).toEqual([249]);
    expect(calls).toEqual([
        { state: "open", limit: 200, cursor: null },
        { state: "open", limit: 200, cursor: "200" },
    ]);
});
