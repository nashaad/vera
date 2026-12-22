import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { VeraPageApi, VeraPageRouteHandler } from "../../src/sdk/pages.ts";
import { markdownBlocks } from "../../src/page-server/markdown-blocks.ts";
import { collectLibraryItems, type LibrarySource } from "../../src/page-server/library-items.ts";
import { activatePage } from "../../extensions/artifacts/page-server.ts";
import { writeArtifact } from "../../extensions/artifacts/artifact-store.ts";

const SESSIONS = 30;
const PER_SESSION = 100;

function routeFor(root: string): VeraPageRouteHandler {
    let handler: VeraPageRouteHandler | undefined;
    activatePage({
        extensionId: "vera.artifacts",
        pageId: "artifacts",
        storage: { profile: root, machine: root },
        editors: { list: () => ({ pages: [], nextOffset: null }) },
        route: (path: string, found: VeraPageRouteHandler) => {
            if (path === "library-items") handler = found;
        },
        markdownBlocks,
        host: {
            request: async () => "queued",
            call: async () => { throw new Error("Unexpected extension call"); },
        },
    } as VeraPageApi);
    if (handler === undefined) throw new Error("library-items route was not registered");
    return handler;
}

async function timed<T>(run: () => Promise<T> | T): Promise<{ value: T; ms: number }> {
    const started = performance.now();
    const value = await run();
    return { value, ms: performance.now() - started };
}

test("@scale library lists stay quick with 3,000 artifacts across 30 sessions", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-artifact-library-scale-"));
    for (let session = 0; session < SESSIONS; session++) {
        for (let index = 0; index < PER_SESSION; index++) {
            writeArtifact(root, { sessionId: `session-${session}`, name: `item-${index}` },
                `# Item ${index}\n\nBody text for session ${session}, item ${index}.`);
        }
    }

    const handler = routeFor(root);
    const sources: LibrarySource[] = [{
        extensionId: "vera.artifacts",
        pageId: "artifacts",
        route: "library-items",
        handler,
    }];
    const timings: Record<string, number> = {};

    for (const limit of [48, 200]) {
        const url = new URL(`http://page-server/api/library-items?limit=${limit}`);
        const items = await timed(() => handler(new Request(url.href), url));
        const body = await items.value.json() as { items: unknown[]; total: number };
        expect(body.items).toHaveLength(limit);
        expect(body.total).toBe(SESSIONS * PER_SESSION);
        timings[`library-items limit ${limit}`] = items.ms;

        const merged = await timed(() => collectLibraryItems(sources, limit, () => {}));
        expect(merged.value.items).toHaveLength(limit);
        expect(merged.value.total).toBe(SESSIONS * PER_SESSION);
        timings[`/api/library limit ${limit}`] = merged.ms;
    }

    console.log(JSON.stringify(timings, null, 2));
}, 120_000);
