import { expect, test } from "bun:test";
import { parseHostStopWaitEvent, stopWaitWireMessage } from "../../src/host/protocol.ts";
import { applyStopWaitEvent, nextStopWaitCard, stopWaitCardUpdate } from "../../clients/tui/stop-wait.ts";
import { waitForIdleHost } from "../../src/release/update-wait.ts";

const host = { schema_version: 3 as const, pid: 4_194_303, started_at: "2026-11-18T00:00:00.000Z", socket_path: "/nonexistent/host.sock", build_id: "vera-old" };

test("@core capable host skips the old poll; old host still waits", async () => {
    let listings = 0;
    const run = async (supported: boolean) => await waitForIdleHost({
        buildId: "vera-new", onWaiting: () => {},
        idle: {
            readLiveHost: async () => host,
            supportsSoftUpdate: async () => supported,
            listBusy: async () => { listings++; return []; },
        },
    });
    await run(true);
    expect(listings).toBe(0);
    await run(false);
    expect(listings).toBe(1);
});

test("@core cold soft-update intent survives the event decoder and reaches the card", () => {
    const wire = stopWaitWireMessage({ type: "wait", kind: "stop", soft_update: true, waiting_on: [{ session_id: "s", name: null, status: "working" }] });
    const event = parseHostStopWaitEvent(JSON.parse(JSON.stringify(wire)));
    const wait = applyStopWaitEvent(undefined, event);
    expect(wait?.softUpdate).toBe(true);
    const card = stopWaitCardUpdate(wait, nextStopWaitCard(undefined, wait));
    expect(card?.request.choices.map((choice) => choice.id)).toEqual(["stop"]);
    expect(parseHostStopWaitEvent({ ...wire, soft_update: "yes" })).toBeUndefined();
});
