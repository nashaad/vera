import { expect, test } from "bun:test";

import type { HostStopResult } from "../src/host/host-control.ts";
import { reconnectWhenIdle } from "../clients/desktop/src/reconnect.ts";

const hostIdentity = { pid: 7, started_at: "2026-12-09T00:00:00.000Z" };

test("reconnects at once when no host socket is known", async () => {
    let restarts = 0;
    const outcome = await reconnectWhenIdle({
        socketPath: undefined,
        identity: async () => {
            throw new Error("the identity is not asked for");
        },
        stop: async () => {
            throw new Error("the host is not asked to stop");
        },
        restart: () => {
            restarts += 1;
        },
    });
    expect(outcome).toEqual({ restarted: true, waited: false });
    expect(restarts).toBe(1);
});

test("waits for the host to stop and to release its socket", async () => {
    const events: string[] = [];
    const outcome = await reconnectWhenIdle({
        socketPath: "/tmp/vera-host.sock",
        identity: async () => hostIdentity,
        stop: async (_path, _identity, onWaiting) => {
            onWaiting([]);
            events.push("stop");
            return { type: "stopped" };
        },
        waitGone: async () => {
            events.push("gone");
            return true;
        },
        restart: () => events.push("restart"),
    });
    expect(outcome).toEqual({ restarted: true, waited: true });
    expect(events).toEqual(["stop", "gone", "restart"]);
});

test("restarts anyway when the host does not answer", async () => {
    let restarts = 0;
    const outcome = await reconnectWhenIdle({
        socketPath: "/tmp/vera-host.sock",
        identity: async () => hostIdentity,
        stop: async () => ({ type: "no_answer" }),
        restart: () => {
            restarts += 1;
        },
    });
    expect(outcome).toEqual({ restarted: true, waited: false });
    expect(restarts).toBe(1);
});

test("leaves a host that refused the stop running and restarts nothing", async () => {
    let restarts = 0;
    const outcome = await reconnectWhenIdle({
        socketPath: "/tmp/vera-host.sock",
        identity: async () => hostIdentity,
        stop: async () => ({ type: "refused", reason: "unavailable", message: "The host refused the stop." }),
        restart: () => {
            restarts += 1;
        },
    });
    expect(outcome).toEqual({ restarted: false, waited: false, reason: "The host refused the stop." });
    expect(restarts).toBe(0);
});

test("leaves a host whose stop was abandoned, unsupported or timed out running", async () => {
    const cases: [HostStopResult, string][] = [
        [{ type: "abandoned", message: "The stop was abandoned." }, "The stop was abandoned."],
        [{ type: "unsupported" }, "This host cannot wait for its turns to end."],
        [{ type: "timed_out" }, "Vera did not stop in time."],
    ];
    for (const [stop, reason] of cases) {
        let restarts = 0;
        const outcome = await reconnectWhenIdle({
            socketPath: "/tmp/vera-host.sock",
            identity: async () => hostIdentity,
            stop: async () => stop,
            restart: () => {
                restarts += 1;
            },
        });
        expect(outcome).toEqual({ restarted: false, waited: false, reason });
        expect(restarts).toBe(0);
    }
});

test("does not restart when the old host still answers after the wait", async () => {
    let restarts = 0;
    const outcome = await reconnectWhenIdle({
        socketPath: "/tmp/vera-host.sock",
        identity: async () => hostIdentity,
        stop: async (_path, _identity, onWaiting) => {
            onWaiting([]);
            return { type: "accepted" };
        },
        waitGone: async () => false,
        restart: () => {
            restarts += 1;
        },
    });
    expect(outcome).toEqual({ restarted: false, waited: true, reason: "Vera did not stop in time." });
    expect(restarts).toBe(0);
});

test("leaves a host that is already stopping to that stop", async () => {
    let restarts = 0;
    const outcome = await reconnectWhenIdle({
        socketPath: "/tmp/vera-host.sock",
        identity: async () => hostIdentity,
        stop: async () => ({
            type: "refused",
            reason: "stop_pending",
            message: "A stop is already pending.",
        }),
        restart: () => {
            restarts += 1;
        },
    });
    expect(outcome).toEqual({
        restarted: false,
        waited: false,
        reason: "A stop is already pending.",
    });
    expect(restarts).toBe(0);
});
