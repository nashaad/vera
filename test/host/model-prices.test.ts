import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createModelPriceSource } from "../../src/host/model-prices.ts";
import { SHIPPED_MODEL_DETAILS_PATH } from "../../src/model/price-list.ts";

const root = mkdtempSync(join(tmpdir(), "vera-model-prices-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

test("@core startup reads shipped data while a slow refresh runs, and a failed fetch is retried after ten minutes", async () => {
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
    await new Promise((resolve) => setTimeout(resolve, 0));
    await source.ready();
    expect(fetches).toBe(1);
    now += 10 * 60_000;
    await source.ready();
    expect(fetches).toBe(2);
});

test("@core an aborted request does not wait for prices, and an empty address fetches nothing until it is changed", async () => {
    const aborted = createModelPriceSource({
        home: join(root, "aborted"), firstWaitMs: 60_000, fetch: (() => new Promise(() => {})) as never,
    });
    await aborted.ready(AbortSignal.abort());
    let fetches = 0;
    let url = "";
    const off = createModelPriceSource({
        home: join(root, "off"), url: () => url, firstWaitMs: 60_000,
        fetch: (async () => { fetches += 1; throw new Error("fetched"); }) as never,
    });
    await off.ready();
    expect(fetches).toBe(0);
    const shipped = JSON.parse(readFileSync(SHIPPED_MODEL_DETAILS_PATH, "utf8")).providers.openai;
    const listed = Object.keys(shipped).find((id) => shipped[id].input !== undefined)!;
    expect(off.listed("openai", listed, 1)?.input).toBe(shipped[listed].input);
    url = "https://prices.invalid/api.json";
    await off.ready();
    expect(fetches).toBe(1);
    const never = createModelPriceSource({ home: join(root, "never") });
    expect(never.listed("openai", listed, 1)?.input).toBe(shipped[listed].input);
});
