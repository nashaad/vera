import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { activatePage } from "../../extensions/artifacts/page-server.ts";
import { writeArtifact } from "../../extensions/artifacts/artifact-store.ts";
import type { VeraAnnexPageApi, VeraAnnexRouteHandler } from "../../src/sdk/annex-pages.ts";

test("artifact snapshots read current markdown with session identity and a byte cap", async () => {
    const profile = mkdtempSync(join(tmpdir(), "artifact-snapshot-"));
    try {
        const routes = new Map<string, VeraAnnexRouteHandler>();
        activatePage({
            storage: { profile, machine: profile },
            editors: { list: () => ({ pages: [], nextOffset: null }) },
            route: (path: string, handler: VeraAnnexRouteHandler) => routes.set(path, handler),
        } as unknown as VeraAnnexPageApi);
        const snapshot = async (query: string) => {
            const url = new URL(`http://annex/api/snapshot?${query}`);
            return await routes.get("snapshot")!(new Request(url.href), url);
        };
        const ref = { sessionId: "s1", name: "raid" };
        writeArtifact(profile, ref, "# First\n\nText");
        expect(await (await snapshot("session=s1&artifact=raid")).json()).toEqual({ ...ref, markdown: "# First\n\nText" });
        writeArtifact(profile, ref, "# Updated\n");
        expect(await (await snapshot("session=s1&artifact=raid")).json()).toEqual({ ...ref, markdown: "# Updated\n" });
        expect((await snapshot("session=s2&artifact=raid")).status).toBe(404);
        expect((await snapshot("session=../bad&artifact=raid")).status).toBe(400);
        writeArtifact(profile, ref, "é".repeat(32769));
        expect((await snapshot("session=s1&artifact=raid")).status).toBe(413);
    } finally {
        rmSync(profile, { recursive: true, force: true });
    }
});
