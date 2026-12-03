import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runArcWait } from "../clients/cli/arc-wait.ts";
import { decodeWaitCursor, encodeWaitCursor } from "../clients/cli/arc-wait-cursor.ts";
import { ArcProtocolError, ArcTransportError, createArcHostClient, type ArcHostClient } from "../src/host/arc-client.ts";
import { createHostArcOwner } from "../src/host/arc-lifecycle.ts";
import { openHostArcStore } from "../src/host/arc-store.ts";
import { startHostServer } from "../src/host/server.ts";

async function withSocket(run: (client: ArcHostClient, store: Awaited<ReturnType<typeof openHostArcStore>>["store"]) => Promise<void>): Promise<void> {
    const directory = await mkdtemp(join(tmpdir(), "vera-arc-wait-"));
    const socketPath = join(directory, "host.sock");
    const owner = createHostArcOwner(join(directory, "arc.db"), Promise.resolve(true), (path) =>
        openHostArcStore(path, async () => ({ account: "local", place: "one" })));
    const server = await startHostServer({
        socketPath,
        lockPath: join(directory, "host.lock"),
        capabilities: ["arc.v1"],
        arcOwner: owner,
    });
    try {
        await run(createArcHostClient(socketPath), (await owner.get()).store);
    } finally {
        await server.close();
        owner.close();
        await rm(directory, { recursive: true, force: true });
    }
}

async function invoke(args: string[], client: ArcHostClient) {
    let stdout = "";
    let stderr = "";
    const code = await runArcWait(args, async () => client, {
        write(text) { stdout += text; },
    }, {
        write(text) { stderr += text; },
    });
    return { code, stdout, stderr };
}

function position(sequence: number): string {
    return encodeWaitCursor({ account: "local", place: "one", sequence });
}

test("@core arc wait reports argument and duplicate flag errors", async () => {
    await withSocket(async (client) => {
        for (const [args, message] of [
            [["-x"], "unknown flag: -x."],
            [["--json"], "unknown flag: --json."],
            [["--json="], "unknown flag: --json."],
            [["--json=1"], "unknown flag: --json."],
            [["--json", "--json"], "unknown flag: --json."],
            [["extra"], "unexpected argument: extra."],
            [["--topic=sea", "--topic=land"], "--topic was given twice."],
            [["--", "-x"], "Flags go before '--'."],
        ] as Array<[string[], string]>) {
            const result = await invoke(args, client);
            expect(result.code).toBe(1);
            expect(result.stderr).toBe(`vera arc: ${message}\n`);
        }
    });
});

test("@core arc wait bounds a missing task reference by Unicode code points", async () => {
    await withSocket(async (client) => {
        const ref = `${"r".repeat(79)}🦜tail`;
        const result = await invoke(["--task", ref], client);
        expect(result.code).toBe(1);
        expect(result.stderr).toBe(`vera arc: task not found: ${"r".repeat(79)}🦜.\n`);
    });
});

test("@core arc wait sees an event written after pinning the tail", async () => {
    await withSocket(async (client, store) => {
        const task = store.createTask({ title: "Chart" });
        const wrapped: ArcHostClient = {
            ...client,
            async getEventTail(options) {
                const tail = await client.getEventTail(options);
                store.addComment(task.id, { body: "after pin" });
                return tail;
            },
        };
        const result = await invoke(["--kind", "comment", "--timeout", "2"], wrapped);
        expect(result.code).toBe(0);
        expect(result.stderr).toBe("");
        const body = JSON.parse(result.stdout);
        expect(body.event.kind).toBe("comment");
        expect(body.event.payload.excerpt).toBe("after pin");
        expect(decodeWaitCursor(body.cursor).sequence).toBe(body.event.seq);
    });
});

test("@core arc wait resumes after a matching event in the middle of a page", async () => {
    await withSocket(async (client, store) => {
        const task = store.createTask({ title: "Chart", topic: "sea" });
        const after = (await client.getEventTail()).sequence;
        store.addComment(task.id, { body: "first" });
        store.addComment(task.id, { body: "second" });
        const first = await invoke(["--since", position(after), "--kind", "comment", "--timeout", "2"], client);
        expect(first.code).toBe(0);
        const firstLine = JSON.parse(first.stdout);
        expect(firstLine.event.payload.excerpt).toBe("first");
        const second = await invoke(["--since", firstLine.cursor, "--kind", "comment", "--timeout", "2"], client);
        expect(second.code).toBe(0);
        const secondLine = JSON.parse(second.stdout);
        expect(secondLine.event.payload.excerpt).toBe("second");
        expect(secondLine.event.seq).toBe(firstLine.event.seq + 1);
    });
});

test("@core arc wait applies task, topic and kind filters", async () => {
    await withSocket(async (client, store) => {
        const first = store.createTask({ title: "Harbour", topic: "land" });
        const second = store.createTask({ title: "Voyage", topic: "sea" });
        const after = (await client.getEventTail()).sequence;
        store.addComment(first.id, { body: "wrong task" });
        store.updateTask(second.id, { title: "Voyage east" });
        store.addComment(second.id, { body: "found" });
        const result = await invoke([
            "--since", position(after), "--task", second.shortId, "--topic", "sea", "--kind", "comment", "--timeout", "2",
        ], client);
        expect(result.code).toBe(0);
        expect(JSON.parse(result.stdout).event.payload.excerpt).toBe("found");
    });
});

test("@core arc wait keeps excluded events paged across polling cycles", async () => {
    await withSocket(async (client, store) => {
        const task = store.createTask({ title: "Chart" });
        const after = (await client.getEventTail()).sequence;
        for (let index = 0; index < 201; index++) {
            store.addComment(task.id, { body: `excluded ${index}` }, { author: { kind: "session", sessionId: "self" } });
        }
        store.addComment(task.id, { body: "wanted" });
        const requests: number[] = [];
        const wrapped: ArcHostClient = {
            ...client,
            async listEvents(options, requestOptions) {
                requests.push(performance.now());
                expect(options?.limit).toBe(50);
                return client.listEvents(options, requestOptions);
            },
        };
        const result = await invoke([
            "--since", position(after), "--exclude-session", "self", "--kind", "comment", "--timeout", "4",
        ], wrapped);
        expect(result.code).toBe(0);
        expect(JSON.parse(result.stdout).event.payload.excerpt).toBe("wanted");
        expect(requests).toHaveLength(5);
        expect(requests[4]! - requests[3]!).toBeGreaterThanOrEqual(900);
    });
}, 8_000);

test("@core arc wait returns a resumable timeout and cancels an in-flight request", async () => {
    await withSocket(async (client, store) => {
        store.createTask({ title: "Chart" });
        const after = (await client.getEventTail()).sequence;
        let aborted = false;
        let calls = 0;
        const wrapped: ArcHostClient = {
            ...client,
            listEvents(_options, requestOptions) {
                calls++;
                return new Promise((_resolve, reject) => {
                    requestOptions?.signal?.addEventListener("abort", () => {
                        aborted = true;
                        reject(new Error("request aborted"));
                    }, { once: true });
                });
            },
        };
        const result = await invoke(["--since", position(after), "--timeout", "1"], wrapped);
        expect(result.code).toBe(2);
        expect(result.stderr).toBe("");
        expect(JSON.parse(result.stdout)).toEqual({ event: null, cursor: position(after), timed_out: true });
        expect(aborted).toBe(true);
        expect(calls).toBe(1);
    });
}, 5_000);

test("@core arc wait reports a tail pin that times out before a cursor exists", async () => {
    await withSocket(async (client) => {
        let aborted = false;
        const wrapped: ArcHostClient = {
            ...client,
            getEventTail(options) {
                return new Promise((_resolve, reject) => {
                    options?.signal?.addEventListener("abort", () => {
                        aborted = true;
                        reject(new Error("request aborted"));
                    }, { once: true });
                });
            },
        };
        const result = await invoke(["--timeout", "1"], wrapped);
        expect(result.code).toBe(1);
        expect(result.stdout).toBe("");
        expect(result.stderr).toContain("timed out");
        expect(aborted).toBe(true);
    });
}, 5_000);

test("@core arc wait retries a lost connection without moving its cursor", async () => {
    await withSocket(async (client, store) => {
        const task = store.createTask({ title: "Chart" });
        const after = (await client.getEventTail()).sequence;
        store.addComment(task.id, { body: "found" });
        let calls = 0;
        const wrapped: ArcHostClient = {
            ...client,
            listEvents(options, requestOptions) {
                calls++;
                if (calls === 1) return Promise.reject(new ArcTransportError("lost", undefined));
                return client.listEvents(options, requestOptions);
            },
        };
        const result = await invoke(["--since", position(after), "--timeout", "3"], wrapped);
        expect(result.code).toBe(0);
        expect(JSON.parse(result.stdout).event.payload.excerpt).toBe("found");
        expect(calls).toBe(2);
    });
}, 5_000);

test("@core arc wait fails on a malformed host reply without retrying", async () => {
    await withSocket(async (client, store) => {
        store.createTask({ title: "Chart" });
        const after = (await client.getEventTail()).sequence;
        let calls = 0;
        const wrapped: ArcHostClient = {
            ...client,
            async listEvents() {
                calls++;
                throw new ArcProtocolError("Invalid arc response");
            },
        };
        const result = await invoke(["--since", position(after), "--timeout", "2"], wrapped);
        expect(result.code).toBe(1);
        expect(result.stdout).toBe("");
        expect(result.stderr).toContain("Invalid arc response");
        expect(calls).toBe(1);
    });
});

test("@core arc wait rejects invalid and foreign cursors", async () => {
    await withSocket(async (client) => {
        const invalid = await invoke(["--since", "not-a-cursor", "--timeout", "1"], client);
        expect(invalid.code).toBe(1);
        expect(invalid.stderr).toContain("invalid wait cursor");
        const foreign = encodeWaitCursor({ account: "other", place: "one", sequence: 0 });
        const mismatch = await invoke(["--since", foreign, "--timeout", "1"], client);
        expect(mismatch.code).toBe(1);
        expect(mismatch.stderr).toContain("another account or place");
    });
});
