import { expect, test } from "bun:test";

import { HostProtocolClient } from "../../clients/ui/src/protocol/client.ts";
import { fetchWorkDetails } from "../../clients/ui/src/state/useWorkDetails.ts";

test("Work details request only displayed IDs in batches of at most 100", async () => {
    const ids = Array.from({ length: 205 }, (_, index) => `session-${index}`);
    const calls: string[][] = [];
    const details = await fetchWorkDetails(ids, async (batch) => {
        calls.push([...batch]);
        return { sessions: Object.fromEntries([...batch, "not-requested"].map((id) => [id, { branch: "main" }])) };
    });
    expect(calls.map((call) => call.length)).toEqual([100, 100, 5]);
    expect(Object.keys(details)).toEqual(ids);
    expect(details["not-requested"]).toBeUndefined();
});

test("Work details stop requesting further batches after the page unmounts", async () => {
    const ids = Array.from({ length: 101 }, (_, index) => `session-${index}`);
    let active = true;
    let calls = 0;
    const details = await fetchWorkDetails(ids, async (batch) => {
        calls += 1;
        active = false;
        return { sessions: { [batch[0]!]: { branch: "main" } } };
    }, () => active);
    expect(calls).toBe(1);
    expect(Object.keys(details)).toEqual([]);
});

test("Work details cancel a queued host request when the page closes", async () => {
    const frames: string[] = [];
    const client = new HostProtocolClient((frame) => frames.push(frame));
    const first = client.getWorkRows(["first"]);
    const controller = new AbortController();
    let active = true;
    const details = fetchWorkDetails(
        ["visible"],
        (ids, signal) => client.getWorkRows(ids, signal),
        () => active,
        controller.signal,
    ).catch((error: Error) => error.message);
    active = false;
    controller.abort();
    expect(await details).toBe("Work details request cancelled.");
    client.feed('{"type":"work_rows","sessions":{}}\n');
    await first;
    await Promise.resolve();
    expect(frames.map((frame) => JSON.parse(frame).session_ids)).toEqual([["first"]]);
});

test("Work details propagate an unavailable host request", async () => {
    await expect(fetchWorkDetails(["session"], async () => {
        throw new Error("unavailable");
    })).rejects.toThrow("unavailable");
});
