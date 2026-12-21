import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { packWebAssets } from "../../scripts/pack-web.ts";
import { exactRoute } from "../../src/page-server/routes.ts";
import { startPageServer, type PageServer } from "../../src/page-server/server.ts";
import {
    pageServerPortPath,
    DEFAULT_PAGE_SERVER_PORT,
    readSavedPageServerPort,
    wantedPageServerPort,
} from "../../src/host/page-server-port.ts";
import { startPageServerProcess, type PageServerProcess } from "../../src/host/page-server-process.ts";

const temporaryDirectories: string[] = [];
const closers: (() => Promise<void> | void)[] = [];

afterAll(async () => {
    for (const close of closers.splice(0).reverse()) {
        await close();
    }
    for (const directory of temporaryDirectories) {
        rmSync(directory, { recursive: true, force: true });
    }
});

function tempDir(prefix: string): string {
    const directory = mkdtempSync(join(tmpdir(), prefix));
    temporaryDirectories.push(directory);
    return directory;
}

let packed: string | undefined;
async function packedAssets(): Promise<string> {
    if (packed === undefined) {
        packed = tempDir("vera-page-server-address-packed-");
        await packWebAssets(packed, { force: true });
    }
    return packed;
}

async function treasureServer(): Promise<PageServer> {
    const server = await startPageServer({
        sessionDirectory: tempDir("vera-page-server-address-sessions-"),
        webRoot: await packedAssets(),
        extraRoutes: [
            exactRoute("/treasure", ({ request }) => new Response(`${request.method} doubloons`)),
        ],
    });
    closers.push(() => server.close());
    return server;
}

function holdPort(): { readonly port: number; release(): void } {
    const holder = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("crow") });
    const port = holder.port ?? 0;
    let released = false;
    const release = (): void => {
        if (released) return;
        released = true;
        holder.stop(true);
    };
    closers.push(release);
    return { port, release };
}

async function startPageServerFor(home: string, defaultHome?: string): Promise<PageServerProcess> {
    const pageServer = await startPageServerProcess({
        home,
        assets: await packedAssets(),
        command: [process.execPath, join(import.meta.dir, "../../src/page-server/main.ts")],
        ...(defaultHome === undefined ? {} : { defaultHome }),
    });
    closers.push(() => pageServer.close());
    return pageServer;
}

function homeWithSavedPort(port: number): string {
    const home = tempDir("vera-page-server-address-home-");
    mkdirSync(join(home, "runtime"), { recursive: true });
    writeFileSync(pageServerPortPath(home), JSON.stringify({ port }));
    return home;
}

test("the page server answers on 127.0.0.1, localhost and vera.localhost", async () => {
    const server = await treasureServer();
    for (const name of ["127.0.0.1", "localhost", "vera.localhost"]) {
        const response = await fetch(`${server.url}treasure`, {
            headers: { host: `${name}:${server.port}` },
        });
        expect(response.status).toBe(200);
    }
});

test("a request naming another host is refused", async () => {
    const server = await treasureServer();
    const response = await fetch(`${server.url}treasure`, {
        headers: { host: `black-flag.example:${server.port}` },
    });
    expect(response.status).toBe(421);
});

test("a POST from another site is refused and one from the page server is served", async () => {
    const server = await treasureServer();
    const post = (origin: string | undefined) => fetch(`${server.url}treasure`, {
        method: "POST",
        headers: origin === undefined ? {} : { origin },
        body: "{}",
    });
    expect((await post("http://black-flag.example")).status).toBe(403);
    expect((await post("null")).status).toBe(403);
    expect((await post(`http://localhost:${server.port + 1}`)).status).toBe(403);
    expect((await post(`http://vera.localhost:${server.port}`)).status).toBe(200);
    expect((await post(`http://127.0.0.1:${server.port}`)).status).toBe(200);
    expect((await post(undefined)).status).toBe(200);
});

test("a busy port fails unless any port will do", async () => {
    const held = holdPort();
    const options = {
        sessionDirectory: tempDir("vera-page-server-address-busy-"),
        webRoot: await packedAssets(),
        port: held.port,
    };
    await expect(startPageServer(options)).rejects.toThrow();
    const server = await startPageServer({ ...options, anyPortIfBusy: true });
    closers.push(() => server.close());
    expect(server.port).not.toBe(held.port);
    expect(server.port).toBeGreaterThan(0);
});

test("a home keeps its page server port across restarts", async () => {
    const free = holdPort();
    free.release();
    const home = homeWithSavedPort(free.port);

    const first = await startPageServerFor(home);
    expect(first.port).toBe(free.port);
    expect(first.url).toBe(`http://127.0.0.1:${free.port}/`);
    expect(first.busyPort).toBeUndefined();
    await first.close();

    const second = await startPageServerFor(home);
    expect(second.port).toBe(free.port);
    expect(readSavedPageServerPort(home)).toBe(free.port);
}, 30_000);

test("a taken port is stood in for one run and asked for again next start", async () => {
    const held = holdPort();
    const home = homeWithSavedPort(held.port);

    const standIn = await startPageServerFor(home);
    expect(standIn.port).not.toBe(held.port);
    expect(standIn.busyPort).toBe(held.port);
    expect(readSavedPageServerPort(home)).toBe(held.port);
    await standIn.close();

    held.release();
    const back = await startPageServerFor(home);
    expect(back.port).toBe(held.port);
    expect(back.busyPort).toBeUndefined();
}, 30_000);

test("a new home other than the default saves a free port, never 8372", async () => {
    const home = tempDir("vera-page-server-address-new-");
    const pageServer = await startPageServerFor(home);
    expect(pageServer.port).not.toBe(DEFAULT_PAGE_SERVER_PORT);
    expect(pageServer.busyPort).toBeUndefined();
    expect(JSON.parse(readFileSync(pageServerPortPath(home), "utf8"))).toEqual({ port: pageServer.port });
}, 30_000);

test("a home other than the default gives up a saved 8372", async () => {
    const home = homeWithSavedPort(DEFAULT_PAGE_SERVER_PORT);
    const pageServer = await startPageServerFor(home);
    expect(pageServer.port).not.toBe(DEFAULT_PAGE_SERVER_PORT);
    expect(pageServer.busyPort).toBeUndefined();
    expect(readSavedPageServerPort(home)).toBe(pageServer.port);
}, 30_000);

test("only the default home asks for 8372", () => {
    const home = tempDir("vera-page-server-address-want-");
    const other = tempDir("vera-page-server-address-other-");
    expect(wantedPageServerPort(home, home)).toEqual({ port: DEFAULT_PAGE_SERVER_PORT, saved: false });
    expect(wantedPageServerPort(other, home)).toEqual({ port: undefined, saved: false });

    const pinned = homeWithSavedPort(9_001);
    expect(wantedPageServerPort(pinned, pinned)).toEqual({ port: 9_001, saved: true });
    const squatter = homeWithSavedPort(DEFAULT_PAGE_SERVER_PORT);
    expect(wantedPageServerPort(squatter, home)).toEqual({ port: undefined, saved: false });
});

test("the default home saves nothing while 8372 is busy", async () => {
    holdDefaultPort();
    const home = tempDir("vera-page-server-address-default-");
    const pageServer = await startPageServerFor(home, home);
    expect(pageServer.port).not.toBe(DEFAULT_PAGE_SERVER_PORT);
    expect(pageServer.busyPort).toBe(DEFAULT_PAGE_SERVER_PORT);
    expect(existsSync(pageServerPortPath(home))).toBe(false);
}, 30_000);

// 8372 is often already held by a running Vera; either way it is busy.
function holdDefaultPort(): void {
    try {
        const holder = Bun.serve({
            hostname: "127.0.0.1",
            port: DEFAULT_PAGE_SERVER_PORT,
            fetch: () => new Response("crow"),
        });
        closers.push(() => holder.stop(true));
    } catch {
    }
}
