import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readNote } from "../../src/page-server/read-note.ts";
import { socketTest } from "../support/socket-probe.ts";

type Reply = (request: Request) => Response | Promise<Response>;

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

function fakePageServer(reply: Reply) {
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: reply });
    cleanups.push(() => server.stop(true));
    return `http://127.0.0.1:${server.port}/`;
}

async function fakeHost(url: string): Promise<string> {
    const directory = mkdtempSync(join(tmpdir(), "vera-read-note-"));
    const socketPath = join(directory, "host.sock");
    const host: Server = createServer((socket: Socket) => {
        socket.setEncoding("utf8");
        socket.on("data", () => socket.end(`${JSON.stringify({ type: "page_server_url", url })}\n`));
    });
    await new Promise<void>((resolve, reject) => {
        host.once("error", reject);
        host.listen(socketPath, resolve);
    });
    cleanups.push(() => {
        host.close();
        rmSync(directory, { recursive: true, force: true });
    });
    return socketPath;
}

function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

socketTest("@core a note is read from the page server read route", async () => {
    let seen: { path: string; body: unknown; origin: string | null } | undefined;
    const pageServer = fakePageServer(async (request) => {
        seen = { path: new URL(request.url).pathname, body: await request.json(), origin: request.headers.get("origin") };
        return json({ title: "Plan", text: "Body text" });
    });
    const socketPath = await fakeHost(pageServer);
    expect(await readNote(socketPath, "n1")).toEqual({ ok: true, title: "Plan", text: "Body text" });
    expect(seen).toEqual({ path: "/x/vera.notes/notes/api/read", body: { id: "n1" }, origin: new URL(pageServer).origin });
});

socketTest("@core a missing note says so", async () => {
    const socketPath = await fakeHost(fakePageServer(() => json({ error: "note not found" }, 404)));
    expect(await readNote(socketPath, "gone")).toEqual({ ok: false, reason: "There is no note with that id." });
});

socketTest("@core any other 404 says Notes is not turned on", async () => {
    const socketPath = await fakeHost(fakePageServer(() => new Response("missing", { status: 404 })));
    expect(await readNote(socketPath, "n1")).toEqual({ ok: false, reason: "Notes is not turned on." });
});

socketTest("@core an address that is not loopback is refused without a request", async () => {
    const socketPath = await fakeHost("http://example.com:8372/");
    expect(await readNote(socketPath, "n1")).toEqual({ ok: false, reason: "Notes did not answer." });
});

socketTest("@core an unreadable reply says Notes did not answer and never names the transport", async () => {
    const socketPath = await fakeHost(fakePageServer(() => json({ title: "Plan", text: 5 })));
    const result = await readNote(socketPath, "n1");
    expect(result).toEqual({ ok: false, reason: "Notes did not answer." });
    expect(JSON.stringify(result)).not.toContain(socketPath);
});
