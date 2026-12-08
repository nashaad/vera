import { expect, test } from "bun:test";
import { HostProtocolClient } from "../../clients/ui/src/protocol/client.ts";

test("work row requests serialize distinct session ids", async () => {
    const frames: string[] = [];
    const client = new HostProtocolClient((frame) => frames.push(frame));
    const first = client.getWorkRows(["first"]);
    const second = client.getWorkRows(["second"]);
    expect(frames.map((frame) => JSON.parse(frame))).toEqual([{ type: "get_work_rows", session_ids: ["first"] }]);
    client.feed('{"type":"work_rows","sessions":{"first":{"turn_started_at":1}}}\n');
    expect((await first).sessions.first?.turn_started_at).toBe(1);
    await Promise.resolve();
    expect(JSON.parse(frames[1]!)).toEqual({ type: "get_work_rows", session_ids: ["second"] });
    client.feed('{"type":"work_rows","sessions":{"second":{"branch":"main"}}}\n');
    expect((await second).sessions.second?.branch).toBe("main");
});

test("work rows carry the thread facts a project view reads", async () => {
    const frames: string[] = [];
    const client = new HostProtocolClient((frame) => frames.push(frame));
    const rows = client.getWorkRows(["thread"]);
    client.feed(`${JSON.stringify({ type: "work_rows", sessions: { thread: {
        name: "Thread title", workspace: "/tmp/project", status: "waiting", updated_at: 1234, live: true, chat: false,
    } } })}\n`);
    expect((await rows).sessions.thread).toEqual({
        name: "Thread title", workspace: "/tmp/project", status: "waiting", updated_at: 1234, live: true, chat: false,
    });
});

test("an older host can reject Work details without blocking the session list", async () => {
    const frames: string[] = [];
    const client = new HostProtocolClient((frame) => frames.push(frame));
    const details = client.getWorkRows(["first"]).catch((error: Error) => error.message);
    client.feed('{"type":"protocol_error","reason":"unsupported_or_invalid_command"}\n');
    const list = client.listAgents();
    client.feed('{"type":"agent_list","agents":[]}\n');
    expect((await list).agents).toEqual([]);
    expect(await details).toBe("The host did not answer work_rows in time.");
    expect(frames.map((frame) => JSON.parse(frame).type)).toEqual(["get_work_rows", "list_agents"]);
}, 8_000);

test("cancelled queued work row requests do not reach the host", async () => {
    const frames: string[] = [];
    const client = new HostProtocolClient((frame) => frames.push(frame));
    const first = client.getWorkRows(["first"]);
    const controller = new AbortController();
    const cancelled = client.getWorkRows(["stale"], controller.signal).catch((error: Error) => error.message);
    const next = client.getWorkRows(["next"]);
    controller.abort();
    expect(await cancelled).toBe("Work details request cancelled.");
    client.feed('{"type":"work_rows","sessions":{}}\n');
    await first;
    await Promise.resolve();
    expect(frames.map((frame) => JSON.parse(frame).session_ids)).toEqual([["first"], ["next"]]);
    client.feed('{"type":"work_rows","sessions":{}}\n');
    await next;
    await expect(client.getWorkRows(["already-cancelled"], controller.signal)).rejects.toThrow("cancelled");
    expect(frames).toHaveLength(2);
});
