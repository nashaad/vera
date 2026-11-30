import { expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { activatePage as activateNotes } from "../../extensions/notes/page-server.ts";
import { activatePage as activateSource } from "../../extensions/notes-source/page-server.ts";
import { veraRuntimeDirectory } from "../../src/profile-paths.ts";
import type { VeraAnnexPageApi, VeraAnnexRouteHandler } from "../../src/sdk/annex-pages.ts";

const editors = [
    { name: "notes", entry: "extensions/notes/page-server.ts", activate: activateNotes },
    { name: "source", entry: "extensions/notes-source/page-server.ts", activate: activateSource },
] as const;

function cacheFiles(): string[] {
    const runtime = veraRuntimeDirectory();
    if (!existsSync(runtime)) return [];
    return readdirSync(runtime, { recursive: true, withFileTypes: true })
        .filter(entry => entry.isFile() && entry.name === "bundle.js")
        .map(entry => join(entry.parentPath, entry.name));
}

function activate(activatePage: typeof activateNotes, storage = veraRuntimeDirectory()): {
    readonly routes: Map<string, VeraAnnexRouteHandler>;
    readonly dispose: (() => Promise<void>) | undefined;
} {
    const routes = new Map<string, VeraAnnexRouteHandler>();
    const page = {
        route: (name: string, handler: VeraAnnexRouteHandler) => routes.set(name, handler),
        storage: { profile: storage, machine: storage },
    } as unknown as VeraAnnexPageApi;
    return { routes, dispose: activatePage(page) as unknown as (() => Promise<void>) | undefined };
}

function request(routes: Map<string, VeraAnnexRouteHandler>, etag?: string): Promise<Response> {
    const url = new URL("http://localhost/bundle");
    return Promise.resolve(routes.get("bundle")!(new Request(url.href, {
        ...(etag === undefined ? {} : { headers: { "if-none-match": etag } }),
    }), url));
}

interface SweepFixture {
    readonly storage: string;
    readonly root: string;
    readonly routes: Map<string, VeraAnnexRouteHandler>;
    readonly dispose: (() => Promise<void>) | undefined;
}

function sweepFixture(activatePage: typeof activateNotes): SweepFixture {
    const storage = mkdtempSync(join(tmpdir(), "vera-bundle-sweep-"));
    const root = join(storage, "bundle-cache");
    mkdirSync(root);
    return { storage, root, ...activate(activatePage, storage) };
}

async function closeSweepFixture(fixture: SweepFixture): Promise<void> {
    await fixture.dispose?.();
    rmSync(fixture.storage, { recursive: true, force: true });
}

const absentPid = 2_000_000_000;

for (const editor of editors) {
    test(`@core ${editor.name} page activation has no static extension imports`, async () => {
        const build = await Bun.build({ entrypoints: [editor.entry], target: "bun", metafile: true });
        expect(build.success).toBe(true);
        const inputs = build.metafile!.inputs as Record<string, { imports: { path: string; kind: string; external?: boolean }[] }>;
        expect(inputs[editor.entry]!.imports.filter(item => item.kind === "import-statement" && !item.external)).toEqual([]);
    });

    test(`@core ${editor.name} routes load only on first request`, async () => {
        const route = editor.name === "notes" ? "editors" : "head";
        const script = `
            import { heapStats } from "bun:jsc";
            await import("data:text/javascript,export default 1");
            const count = () => { Bun.gc(true); return heapStats().objectTypeCounts.ModuleRecord; };
            const before = count();
            const entry = await import(${JSON.stringify(`./${editor.entry}`)});
            const imported = count();
            const handlers = new Map();
            const dispose = entry.activatePage({
                route: (name, handler) => handlers.set(name, handler),
                editors: { list: () => ({ pages: [], nextOffset: null }) },
                host: { call: async () => null },
            });
            const activated = count();
            const url = new URL("http://localhost/${route}");
            const request = new Request(url, ${editor.name === "notes" ? "{}" : '{ method: "POST", body: "{}" }'});
            await handlers.get("${route}")(request, url);
            const requested = count();
            await dispose?.();
            console.log(JSON.stringify({ before, imported, activated, requested }));
        `;
        const child = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe", stderr: "pipe", env: { ...process.env } });
        const [output, error, status] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
        expect(status, error).toBe(0);
        const result = JSON.parse(output) as { before: number; imported: number; activated: number; requested: number };
        expect(result.imported - result.before).toBe(1);
        expect(result.activated).toBe(result.imported);
        expect(result.requested).toBeGreaterThan(result.activated);
    });

    test(`@core ${editor.name} lazy routes match the loaded routes`, async () => {
        const lazy = activate(editor.activate);
        const loaded = editor.name === "notes"
            ? await import("../../extensions/notes/page-routes.ts")
            : await import("../../extensions/notes-source/page-routes.ts");
        const handlers = new Map<string, VeraAnnexRouteHandler>();
        const dispose = loaded.activatePage({
            route: (name, handler) => { handlers.set(name, handler); },
        } as VeraAnnexPageApi);
        try {
            expect([...lazy.routes.keys()].sort()).toEqual([...handlers.keys()].sort());
        } finally {
            await lazy.dispose?.();
            await dispose();
        }
    });

    test(`@core ${editor.name} bundle is built once, file-backed and removed on dispose`, async () => {
        const before = new Set(cacheFiles());
        const build = spyOn(Bun, "build");
        const { routes, dispose } = activate(editor.activate);
        try {
            expect(build).toHaveBeenCalledTimes(0);
            const [first, second, third] = await Promise.all([request(routes), request(routes), request(routes)]);
            expect(build).toHaveBeenCalledTimes(1);
            expect(first.status).toBe(200);
            expect(first.headers.get("cache-control")).toBe("no-cache");
            const bytes = Buffer.from(await first.arrayBuffer());
            expect(Buffer.from(await second.arrayBuffer())).toEqual(bytes);
            expect(Buffer.from(await third.arrayBuffer())).toEqual(bytes);
            const etag = first.headers.get("etag");
            expect(etag).toBe(`"${createHash("sha256").update(bytes).digest("hex")}"`);
            const files = cacheFiles().filter(path => !before.has(path));
            expect(files).toHaveLength(1);
            expect(readFileSync(files[0]!)).toEqual(bytes);
            const changed = Buffer.from("file-backed response");
            writeFileSync(files[0]!, changed);
            const later = await request(routes);
            expect(Buffer.from(await later.arrayBuffer())).toEqual(changed);
            writeFileSync(files[0]!, bytes);
            expect(build).toHaveBeenCalledTimes(1);
            const unchanged = await request(routes, etag!);
            expect(unchanged.status).toBe(304);
            expect(unchanged.headers.get("etag")).toBe(etag);
            expect(unchanged.headers.get("cache-control")).toBe("no-cache");
            expect(await unchanged.text()).toBe("");
            expect((await request(routes, `"other", W/${etag}`)).status).toBe(304);
            expect((await request(routes, "*")).status).toBe(304);
            expect((await request(routes, '"other"')).status).toBe(200);
            expect(dispose).toBeDefined();
            await dispose!();
            expect(existsSync(files[0]!)).toBe(false);
        } finally {
            await dispose?.();
            build.mockRestore();
        }
    });

    test(`@core ${editor.name} bundle retries a failed first build`, async () => {
        const before = new Set(cacheFiles());
        const build = spyOn(Bun, "build");
        build.mockImplementationOnce(async () => { throw new Error("build failed"); });
        const { routes, dispose } = activate(editor.activate);
        try {
            await expect(request(routes)).rejects.toThrow("build failed");
            expect(cacheFiles().filter(path => !before.has(path))).toEqual([]);
            const retry = await request(routes);
            expect(retry.status).toBe(200);
            expect((await retry.arrayBuffer()).byteLength).toBeGreaterThan(0);
            expect(build).toHaveBeenCalledTimes(2);
        } finally {
            await dispose?.();
            build.mockRestore();
        }
    });

    test(`@core ${editor.name} bundle stays in page-provided storage`, async () => {
        const storage = mkdtempSync(join(tmpdir(), "vera-page-storage-"));
        const routes = new Map<string, VeraAnnexRouteHandler>();
        const dispose = editor.activate({
            route: (name: string, handler: VeraAnnexRouteHandler) => { routes.set(name, handler); },
            storage: { profile: storage, machine: storage },
        } as unknown as VeraAnnexPageApi) as unknown as (() => Promise<void>) | undefined;
        try {
            const response = await request(routes);
            expect(response.status).toBe(200);
            await response.arrayBuffer();
            const cacheRoot = join(storage, "bundle-cache");
            const directories = readdirSync(cacheRoot).filter(name => name.startsWith("annex-"));
            expect(directories).toHaveLength(1);
            const file = join(cacheRoot, directories[0]!, "bundle.js");
            expect(existsSync(file)).toBe(true);
            await dispose!();
            expect(existsSync(file)).toBe(false);
        } finally {
            await dispose?.();
            rmSync(storage, { recursive: true, force: true });
        }
    });

    test(`@core ${editor.name} bundle removes an abandoned cache directory`, async () => {
        const fixture = sweepFixture(editor.activate);
        const abandoned = join(fixture.root, `annex-${editor.name}-${absentPid}-stale`);
        mkdirSync(abandoned);
        writeFileSync(join(abandoned, "bundle.js"), "old bundle");
        const probe = spyOn(process, "kill").mockImplementation((pid, signal) => {
            expect(pid).toBe(absentPid);
            expect(signal).toBe(0);
            throw Object.assign(new Error("missing process"), { code: "ESRCH" });
        });
        try {
            const response = await request(fixture.routes);
            expect(response.status).toBe(200);
            await response.arrayBuffer();
            expect(probe).toHaveBeenCalledWith(absentPid, 0);
            expect(existsSync(abandoned)).toBe(false);
        } finally {
            probe.mockRestore();
            await closeSweepFixture(fixture);
        }
    });

    test(`@core ${editor.name} bundle keeps a live process cache directory`, async () => {
        const fixture = sweepFixture(editor.activate);
        const live = join(fixture.root, `annex-${editor.name}-${process.pid}-live`);
        mkdirSync(live);
        const probe = spyOn(process, "kill").mockReturnValue(true);
        try {
            const response = await request(fixture.routes);
            expect(response.status).toBe(200);
            await response.arrayBuffer();
            expect(probe).toHaveBeenCalledWith(process.pid, 0);
            expect(existsSync(live)).toBe(true);
        } finally {
            probe.mockRestore();
            await closeSweepFixture(fixture);
        }
    });

    for (const code of ["EPERM", "EIO"]) {
        test(`@core ${editor.name} bundle keeps a cache when the pid probe returns ${code}`, async () => {
            const fixture = sweepFixture(editor.activate);
            const retained = join(fixture.root, `annex-${editor.name}-${absentPid}-retained`);
            mkdirSync(retained);
            const probe = spyOn(process, "kill").mockImplementation(() => {
                throw Object.assign(new Error("probe failed"), { code });
            });
            try {
                const response = await request(fixture.routes);
                expect(response.status).toBe(200);
                await response.arrayBuffer();
                expect(probe).toHaveBeenCalledWith(absentPid, 0);
                expect(existsSync(retained)).toBe(true);
            } finally {
                probe.mockRestore();
                await closeSweepFixture(fixture);
            }
        });
    }

    test(`@core ${editor.name} bundle keeps another page's cache directory`, async () => {
        const fixture = sweepFixture(editor.activate);
        const otherName = editor.name === "notes" ? "source" : "notes";
        const other = join(fixture.root, `annex-${otherName}-${absentPid}-stale`);
        mkdirSync(other);
        const probe = spyOn(process, "kill").mockImplementation(() => {
            throw Object.assign(new Error("missing process"), { code: "ESRCH" });
        });
        try {
            const response = await request(fixture.routes);
            expect(response.status).toBe(200);
            await response.arrayBuffer();
            expect(probe).not.toHaveBeenCalled();
            expect(existsSync(other)).toBe(true);
        } finally {
            probe.mockRestore();
            await closeSweepFixture(fixture);
        }
    });

    test(`@core ${editor.name} bundle keeps unrelated cache entries`, async () => {
        const fixture = sweepFixture(editor.activate);
        const names = [
            `unrelated-${absentPid}-stale`,
            `annex-${editor.name}-notapid-stale`,
            `annex-${editor.name}-${absentPid}`,
            `annex-${editor.name}-0-stale`,
        ];
        for (const name of names) mkdirSync(join(fixture.root, name));
        const file = join(fixture.root, `annex-${editor.name}-${absentPid}-file`);
        writeFileSync(file, "not a directory");
        const probe = spyOn(process, "kill").mockImplementation(() => {
            throw Object.assign(new Error("missing process"), { code: "ESRCH" });
        });
        try {
            const response = await request(fixture.routes);
            expect(response.status).toBe(200);
            await response.arrayBuffer();
            expect(probe).not.toHaveBeenCalled();
            for (const name of names) expect(existsSync(join(fixture.root, name))).toBe(true);
            expect(existsSync(file)).toBe(true);
        } finally {
            probe.mockRestore();
            await closeSweepFixture(fixture);
        }
    });

    test(`@core ${editor.name} bundle builds when cache listing fails`, async () => {
        const fixture = sweepFixture(editor.activate);
        if (editor.name === "notes") await import("../../extensions/notes/page-routes.ts");
        else await import("../../extensions/notes-source/page-routes.ts");
        const listing = spyOn(fs, "readdirSync").mockImplementationOnce(() => {
            throw Object.assign(new Error("listing failed"), { code: "EACCES" });
        });
        try {
            const response = await request(fixture.routes);
            expect(response.status).toBe(200);
            await response.arrayBuffer();
            expect(listing).toHaveBeenCalledWith(fixture.root, { withFileTypes: true });
        } finally {
            listing.mockRestore();
            await closeSweepFixture(fixture);
        }
    });

    test(`@core ${editor.name} bundle builds and continues when cache removal fails`, async () => {
        const fixture = sweepFixture(editor.activate);
        const blocked = join(fixture.root, `annex-${editor.name}-${absentPid}-blocked`);
        const abandoned = join(fixture.root, `annex-${editor.name}-${absentPid}-other`);
        mkdirSync(blocked);
        mkdirSync(abandoned);
        const probe = spyOn(process, "kill").mockImplementation(() => {
            throw Object.assign(new Error("missing process"), { code: "ESRCH" });
        });
        const realRemove = fs.rmSync;
        const remove = spyOn(fs, "rmSync").mockImplementation((path, options) => {
            if (path === blocked) throw new Error("removal failed");
            return realRemove(path, options);
        });
        try {
            const response = await request(fixture.routes);
            expect(response.status).toBe(200);
            await response.arrayBuffer();
            expect(remove).toHaveBeenCalledWith(blocked, { recursive: true, force: true });
            expect(existsSync(blocked)).toBe(true);
            expect(existsSync(abandoned)).toBe(false);
        } finally {
            remove.mockRestore();
            probe.mockRestore();
            await closeSweepFixture(fixture);
        }
    });

    test(`@core ${editor.name} disposal waits for an in-flight build`, async () => {
        const before = new Set(cacheFiles());
        const realBuild = Bun.build.bind(Bun);
        let start!: () => void;
        let release!: () => void;
        const started = new Promise<void>(resolve => { start = resolve; });
        const gate = new Promise<void>(resolve => { release = resolve; });
        const build = spyOn(Bun, "build");
        build.mockImplementationOnce(async options => {
            start();
            await gate;
            return realBuild(options);
        });
        const { routes, dispose } = activate(editor.activate);
        try {
            const response = request(routes);
            await started;
            const first = dispose!();
            let secondFinished = false;
            const second = dispose!().then(() => { secondFinished = true; });
            await Promise.resolve();
            expect(secondFinished).toBe(false);
            release();
            await expect(response).rejects.toThrow("disposed");
            await Promise.all([first, second]);
            expect(cacheFiles().filter(path => !before.has(path))).toEqual([]);
        } finally {
            release();
            await dispose?.();
            build.mockRestore();
        }
    });

    test(`@core ${editor.name} bundle is removed on normal process exit`, async () => {
        const home = mkdtempSync(join(tmpdir(), "vera-bundle-exit-"));
        try {
            const script = `
                import { existsSync, readdirSync } from "node:fs";
                import { join } from "node:path";
                const entry = await import(${JSON.stringify(`./${editor.entry}`)});
                const handlers = new Map();
                entry.activatePage({
                    route: (name, handler) => handlers.set(name, handler),
                    storage: { profile: join(process.env.VERA_HOME, "runtime") },
                });
                const url = new URL("http://localhost/bundle");
                const response = await handlers.get("bundle")(new Request(url), url);
                await response.arrayBuffer();
                const runtime = join(process.env.VERA_HOME, "runtime");
                const cacheRoot = join(runtime, "bundle-cache");
                const directory = readdirSync(cacheRoot).find(name => name.startsWith("annex-"));
                const file = join(cacheRoot, directory, "bundle.js");
                console.log(JSON.stringify({ file, existed: existsSync(file) }));
            `;
            const child = Bun.spawn([process.execPath, "-e", script], {
                stdout: "pipe", stderr: "pipe", env: { ...process.env, VERA_HOME: home },
            });
            const [output, error, status] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
            expect(status, error).toBe(0);
            const result = JSON.parse(output) as { file: string; existed: boolean };
            expect(result.existed).toBe(true);
            expect(existsSync(result.file)).toBe(false);
        } finally {
            rmSync(home, { recursive: true, force: true });
        }
    });
}
