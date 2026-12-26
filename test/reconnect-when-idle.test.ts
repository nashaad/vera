import { expect, test } from "bun:test";

import type { HostIdentity, HostStopResult } from "../src/host/host-control.ts";
import { isNewHost, reconnectWhenIdle, waitForNewHost } from "../clients/desktop/src/reconnect.ts";

const hostIdentity = { pid: 7, started_at: "2026-12-09T00:00:00.000Z" };
const newHostIdentity = { pid: 8, started_at: "2026-12-23T00:00:00.000Z" };

/** A fake clock whose sleep advances time, so polling runs without real waits. */
function fakeClock(stepMs = 100) {
    let at = 0;
    let sleeps = 0;
    return {
        now: () => at,
        sleep: async (ms: number) => {
            sleeps += 1;
            at += Math.max(ms, stepMs);
        },
        get sleeps() {
            return sleeps;
        },
    };
}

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
        waitUp: async () => {
            throw new Error("there is nothing to poll without a socket");
        },
        restart: () => {
            restarts += 1;
        },
    });
    expect(outcome).toEqual({ restarted: true, waited: false });
    expect(restarts).toBe(1);
});

test("waits for the host to stop and to release its socket, then for the new host", async () => {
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
        waitUp: async () => {
            events.push("up");
            return true;
        },
    });
    expect(outcome).toEqual({ restarted: true, waited: true });
    expect(events).toEqual(["stop", "gone", "restart", "up"]);
});

test("restarts and waits for a new host when the host does not answer, comparing with the old identity", async () => {
    const seen: (HostIdentity | undefined)[] = [];
    const outcome = await reconnectWhenIdle({
        socketPath: "/tmp/vera-host.sock",
        identity: async () => hostIdentity,
        stop: async () => ({ type: "no_answer" }),
        restart: () => undefined,
        waitUp: async (_path, previous) => {
            seen.push(previous);
            return true;
        },
    });
    expect(outcome).toEqual({ restarted: true, waited: false });
    expect(seen).toEqual([hostIdentity]);
});

test("a host that stopped is replaced only after the new host answers, and a host that never comes up gives the reason", async () => {
    const outcome = await reconnectWhenIdle({
        socketPath: "/tmp/vera-host.sock",
        identity: async () => hostIdentity,
        stop: async () => ({ type: "stopped" }),
        waitGone: async () => true,
        restart: () => undefined,
        waitUp: async () => false,
    });
    expect(outcome).toEqual({
        restarted: true,
        waited: false,
        reason: "Vera did not start again in time.",
    });
});

test("with no host known before the restart, any host that answers counts as up", async () => {
    const seen: (HostIdentity | undefined)[] = [];
    const outcome = await reconnectWhenIdle({
        socketPath: "/tmp/vera-host.sock",
        identity: async () => undefined,
        stop: async () => {
            throw new Error("no host is asked to stop");
        },
        restart: () => undefined,
        waitUp: async (_path, previous) => {
            seen.push(previous);
            return true;
        },
    });
    expect(outcome).toEqual({ restarted: true, waited: false });
    expect(seen).toEqual([undefined]);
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

test("a new host resolves the wait only once it answers", async () => {
    const answers: (HostIdentity | undefined)[] = [hostIdentity, undefined, newHostIdentity];
    const clock = fakeClock();
    const up = await waitForNewHost(
        "/tmp/vera-host.sock",
        hostIdentity,
        async () => answers.shift(),
        clock,
    );
    expect(up).toBe(true);
    expect(clock.sleeps).toBe(2);
});

test("an old host that still answers does not count as up", async () => {
    const clock = fakeClock();
    const up = await waitForNewHost(
        "/tmp/vera-host.sock",
        hostIdentity,
        async () => hostIdentity,
        { ...clock, timeoutMs: 1_000 },
    );
    expect(up).toBe(false);
});

test("the wait gives up at its deadline", async () => {
    const clock = fakeClock();
    const up = await waitForNewHost(
        "/tmp/vera-host.sock",
        hostIdentity,
        async () => undefined,
        { ...clock, timeoutMs: 20_000 },
    );
    expect(up).toBe(false);
    expect(clock.now()).toBeGreaterThanOrEqual(20_000);
});

test("a new identity differs by pid or start time, and any identity counts with no previous one", () => {
    expect(isNewHost(hostIdentity, newHostIdentity)).toBe(true);
    expect(isNewHost(hostIdentity, { pid: 7, started_at: "2026-12-23T00:00:00.000Z" })).toBe(true);
    expect(isNewHost(hostIdentity, hostIdentity)).toBe(false);
    expect(isNewHost(undefined, hostIdentity)).toBe(true);
});
