import { expect, test } from "bun:test";

import { HostConnectionClosedError } from "../../src/host/connection.ts";
import type { ControlPeer } from "../../src/host/pool/control.ts";
import { WorkerGlobals } from "../../src/host/pool/worker-globals.ts";
import { WorkerControlLink } from "../../src/host/pool/worker-link.ts";

const LEASE = { kind: "api_key", key: "crow-key" } as const;

function hostAnswering(request: (args: readonly unknown[]) => Promise<unknown>): ControlPeer {
    return {
        setHandler() {}, setEventHandler() {},
        request: (_method: string, args: readonly unknown[]) => request(args),
    } as unknown as ControlPeer;
}

function globalsFor(link: WorkerControlLink, nextHostTimeoutMs = 1_000): WorkerGlobals {
    return new WorkerGlobals(link, "/crow", "/crow/config.toml", "/crow/preferences.json", nextHostTimeoutMs);
}

test("@core a credential request made without a host waits for the next one", async () => {
    const link = new WorkerControlLink();
    const requests: (readonly unknown[])[] = [];
    const lease = globalsFor(link).lease("nest", "old-token");
    link.bind(hostAnswering(async (args) => { requests.push(args); return LEASE; }), false);
    await Bun.sleep(5);
    expect(requests).toEqual([]);
    link.activate();
    expect(await lease).toEqual(LEASE);
    expect(requests).toEqual([["nest", "old-token"]]);
});

test("@core a credential request cut off by a lost host is not repeated on the next one", async () => {
    const link = new WorkerControlLink();
    const cut = Promise.withResolvers<unknown>();
    const lost = hostAnswering(() => cut.promise);
    let repeats = 0;
    link.bind(lost);
    const lease = globalsFor(link).lease("nest");
    cut.reject(new HostConnectionClosedError(false));
    link.unbind(lost);
    link.bind(hostAnswering(async () => { repeats += 1; return LEASE; }));
    await expect(lease).rejects.toBeInstanceOf(HostConnectionClosedError);
    expect(repeats).toBe(0);
});

test("@core a cancelled turn stops waiting for the next host", async () => {
    const controller = new AbortController();
    const lease = globalsFor(new WorkerControlLink()).lease("nest", undefined, controller.signal);
    controller.abort(new Error("crow cancelled"));
    await expect(lease).rejects.toThrow("crow cancelled");
});

test("a credential request ends as a lost connection when no host comes back", async () => {
    const lease = globalsFor(new WorkerControlLink(), 10).lease("nest");
    await expect(lease).rejects.toBeInstanceOf(HostConnectionClosedError);
});

test("a slow credential request to a running host is not cut off", async () => {
    const link = new WorkerControlLink();
    link.bind(hostAnswering(async () => { await Bun.sleep(40); return LEASE; }));
    expect(await globalsFor(link, 5).lease("nest")).toEqual(LEASE);
});

test("a refused credential request is not repeated", async () => {
    const link = new WorkerControlLink();
    let requests = 0;
    link.bind(hostAnswering(async () => { requests += 1; throw new Error("No credential for nest"); }));
    await expect(globalsFor(link).lease("nest")).rejects.toThrow("No credential for nest");
    expect(requests).toBe(1);
});
