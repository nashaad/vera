import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createModelPriceSource } from "../../src/host/model-prices.ts";

const root = mkdtempSync(join(tmpdir(), "vera-model-prices-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

test("@core a slow price list is waited for with a bound, and a failed fetch is retried after ten minutes", async () => {
    let fetches = 0;
    let now = 1_000;
    const pending = Promise.withResolvers<never>();
    const source = createModelPriceSource({
        home: join(root, "stuck"), firstWaitMs: 20, now: () => now,
        fetch: (() => { fetches += 1; return pending.promise; }) as never,
    });
    const started = performance.now();
    await source.ready();
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(source.listed("stub", "parrot", 1_000)).toBeUndefined();
    pending.reject(new Error("unreachable"));
    await source.ready();
    expect(fetches).toBe(1);
    now += 10 * 60_000;
    await source.ready();
    expect(fetches).toBe(2);
});

test("@core an aborted request does not wait for prices, and an empty address fetches nothing", async () => {
    const aborted = createModelPriceSource({
        home: join(root, "aborted"), firstWaitMs: 60_000, fetch: (() => new Promise(() => {})) as never,
    });
    await aborted.ready(AbortSignal.abort());
    let fetches = 0;
    const off = createModelPriceSource({
        home: join(root, "off"), url: "", firstWaitMs: 60_000,
        fetch: (async () => { fetches += 1; throw new Error("fetched"); }) as never,
    });
    await off.ready();
    expect(fetches).toBe(0);
});
