import { expect, test } from "bun:test";
import { keepPageShowing, listenForPageShow, requestPageShow, showKeptPage } from "../../clients/ui/src/views/page-show.ts";

test("page show requests reach the specified tab, including after it connects", async () => {
    const path = "/x/vera.notes/notes";
    const seen: string[] = [];
    const other = listenForPageShow(path, async (_id, query) => {
        seen.push(`other:${query.note}`);
        return true;
    }, "other");
    const waiting = requestPageShow(path, { note: "crow" }, "target");
    expect(seen).toEqual([]);
    const target = listenForPageShow(path, async (_id, query) => {
        seen.push(`target:${query.note}`);
        return true;
    }, "target");
    expect(await waiting).toBe(true);
    expect(await requestPageShow(path, { note: "nest" }, "target")).toBe(true);
    expect(await requestPageShow(path, { note: "other" }, "other")).toBe(true);
    expect(seen).toEqual(["target:crow", "target:nest", "other:other"]);
    target();
    other();
});

test("cancelled targeted page shows do not replay and queued shows keep their order", async () => {
    const path = "/x/vera.notes/notes";
    const controller = new AbortController();
    const cancelled = requestPageShow(path, { note: "old" }, "moving", controller.signal);
    controller.abort();
    expect(await cancelled).toBe(false);
    const first = requestPageShow(path, { note: "first" }, "moving");
    const second = requestPageShow(path, { note: "second" }, "moving");
    const seen: string[] = [];
    const stop = listenForPageShow(path, async (_id, query) => {
        seen.push(query.note!);
        return true;
    }, "moving");
    expect(await first).toBe(true);
    expect(await second).toBe(true);
    expect(seen).toEqual(["first", "second"]);
    stop();
});

test("durable page shows reach late and replacement connections once before queued requests", async () => {
    const path = "/x/vera.notes/notes";
    const seen: string[] = [];
    const stopKeeping = keepPageShowing(path, { note: "crow" }, "durable");
    const queued = requestPageShow(path, { note: "nest" }, "durable");
    const queuedSecond = requestPageShow(path, { note: "egg" }, "durable");
    const stopFirst = listenForPageShow(path, async (_id, query) => {
        seen.push(`first:${query.note}`);
        return true;
    }, "durable");
    expect(await queued).toBe(true);
    expect(await queuedSecond).toBe(true);
    stopFirst();
    const stopSecond = listenForPageShow(path, async (_id, query) => {
        seen.push(`second:${query.note}`);
        return true;
    }, "durable");
    stopFirst();
    expect(await requestPageShow(path, { note: "later" }, "durable")).toBe(true);
    expect(seen).toEqual(["first:crow", "first:nest", "first:egg", "second:crow", "second:later"]);
    stopKeeping();
    stopSecond();
    const stopThird = listenForPageShow(path, async (_id, query) => {
        seen.push(`third:${query.note}`);
        return true;
    }, "durable");
    expect(seen).toHaveLength(5);
    stopThird();
});

test("durable note remains available after the one-shot wait expires", async () => {
    const path = "/x/vera.notes/notes";
    const stopKeeping = keepPageShowing(path, { note: "crow" }, "late");
    const expired = requestPageShow(path, { note: "other" }, "late");
    expect(await expired).toBe(false);
    const seen: string[] = [];
    const stop = listenForPageShow(path, async (_id, query) => {
        seen.push(query.note!);
        return true;
    }, "late");
    expect(seen).toEqual(["crow"]);
    stopKeeping();
    stop();
}, 20_000);

test("reusing a durable page shows it now or once on a later connection", async () => {
    const path = "/x/vera.notes/notes";
    const seen: string[] = [];
    const keep = keepPageShowing(path, { note: "crow" }, "reuse");
    showKeptPage(path, "reuse");
    showKeptPage(path, "reuse");
    const stop = listenForPageShow(path, async (_id, query) => { seen.push(query.note!); return true; }, "reuse");
    expect(seen).toEqual(["crow"]);
    showKeptPage(path, "reuse");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(seen).toEqual(["crow", "crow"]);
    keep();
    showKeptPage(path, "reuse");
    expect(seen).toEqual(["crow", "crow"]);
    stop();
});

test("durable replay waits before handing queued requests to a late handler", async () => {
    const path = "/x/vera.notes/notes";
    const seen: string[] = [];
    const completions: ((value: boolean) => void)[] = [];
    const keep = keepPageShowing(path, { note: "crow" }, "serial");
    const first = requestPageShow(path, { note: "nest" }, "serial");
    const second = requestPageShow(path, { note: "egg" }, "serial");
    const stop = listenForPageShow(path, (_id, query) => {
        seen.push(query.note!);
        return new Promise((resolve) => completions.push(resolve));
    }, "serial");
    expect(seen).toEqual(["crow"]);
    completions.shift()!(true);
    await Promise.resolve(); await Promise.resolve();
    expect(seen).toEqual(["crow", "nest"]);
    completions.shift()!(true);
    expect(await first).toBe(true);
    await Promise.resolve(); await Promise.resolve();
    expect(seen).toEqual(["crow", "nest", "egg"]);
    completions.shift()!(true);
    expect(await second).toBe(true);
    keep(); stop();
});

test("queued one-shot survives an interrupted replay and goes to the replacement frame", async () => {
    const path = "/x/vera.notes/notes";
    const seen: string[] = [];
    let finishOld: ((shown: boolean) => void) | undefined;
    const keep = keepPageShowing(path, { note: "crow" }, "reconnect");
    const stopOld = listenForPageShow(path, (_id, query) => {
        seen.push(`old:${query.note}`);
        return new Promise((resolve) => { finishOld = resolve; });
    }, "reconnect");
    const queued = requestPageShow(path, { note: "nest" }, "reconnect");
    stopOld();
    const stopNew = listenForPageShow(path, async (_id, query) => {
        seen.push(`new:${query.note}`);
        return true;
    }, "reconnect");
    stopOld();
    expect(await queued).toBe(true);
    finishOld!(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(seen).toEqual(["old:crow", "new:crow", "new:nest"]);
    keep(); stopNew();
});

test("repeated durable shows keep one in flight and one coalesced replay", async () => {
    const path = "/x/vera.notes/notes";
    const completions: ((shown: boolean) => void)[] = [];
    let delivered = 0;
    const keep = keepPageShowing(path, { note: "crow" }, "bounded");
    const stop = listenForPageShow(path, () => {
        delivered++;
        return new Promise((resolve) => completions.push(resolve));
    }, "bounded");
    for (let index = 0; index < 1000; index++) showKeptPage(path, "bounded");
    expect(delivered).toBe(1);
    expect(completions).toHaveLength(1);
    completions.shift()!(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(delivered).toBe(2);
    expect(completions).toHaveLength(1);
    completions.shift()!(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(delivered).toBe(2);
    keep(); stop();
});

test("durable page show replacement cannot be removed by stale cleanup", async () => {
    const path = "/x/vera.notes/notes";
    const seen: string[] = [];
    const old = keepPageShowing(path, { note: "old" }, "replacement");
    const current = keepPageShowing(path, { note: "new" }, "replacement");
    old();
    const stop = listenForPageShow(path, async (_id, query) => {
        seen.push(query.note!);
        return true;
    }, "replacement");
    expect(seen).toEqual(["new"]);
    current();
    stop();
});
