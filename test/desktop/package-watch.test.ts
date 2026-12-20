import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync, type FSWatcher } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { watchSettled } from "../../clients/desktop/src/package-watch.ts";

// A busy macOS machine can deliver the first file event several seconds late.
const EVENT_LIMIT_MS = 30_000;

async function waitFor(check: () => boolean, ms = EVENT_LIMIT_MS): Promise<void> {
    const deadline = Date.now() + ms;
    while (!check() && Date.now() < deadline) await Bun.sleep(20);
}

function withFolder(run: (folder: string) => Promise<void>): Promise<void> {
    const folder = mkdtempSync(join(tmpdir(), "vera-package-watch-"));
    return run(folder).finally(() => rmSync(folder, { recursive: true, force: true }));
}

test("@core a burst of changes is reported once, after it goes quiet", async () => {
    let change = (): void => {};
    let closed = false;
    let settled = 0;
    const stop = watchSettled("packages", 50, () => {
        settled += 1;
    }, (_directory, changed) => {
        change = changed;
        return Object.assign(new EventEmitter(), { close: () => { closed = true; } }) as unknown as FSWatcher;
    });
    for (const reported of [1, 2]) {
        for (let write = 0; write < 3; write += 1) change();
        expect(settled).toBe(reported - 1);
        await waitFor(() => settled >= reported);
        await Bun.sleep(150);
        expect(settled).toBe(reported);
    }
    change();
    stop();
    await Bun.sleep(150);
    expect(settled).toBe(2);
    expect(closed).toBe(true);
});

// Not core: macOS can hold file events back for longer than any sensible limit while the disk is busy.
test("an install in the package folder reaches the window once, after it settles", async () => {
    await withFolder(async (folder) => {
        let settled = 0;
        let lastSettled = 0;
        const stop = watchSettled(folder, 100, () => {
            settled += 1;
            lastSettled = Date.now();
        });
        try {
            writeFileSync(join(folder, "probe"), "");
            await waitFor(() => settled > 0);
            expect(settled, "watcher did not report the probe").toBeGreaterThan(0);
            await waitFor(() => Date.now() - lastSettled >= 250);
            expect(Date.now() - lastSettled, "probe notifications did not go quiet").toBeGreaterThanOrEqual(250);
            settled = 0;

            mkdirSync(join(folder, ".tmp-1"));
            mkdirSync(join(folder, ".tmp-1", "inner"));
            renameSync(join(folder, ".tmp-1"), join(folder, "1.0.0-local.1"));
            await waitFor(() => settled > 0);
            await Bun.sleep(250);
            expect(settled).toBe(1);
        } finally {
            stop();
        }
    });
}, 3 * EVENT_LIMIT_MS);

test("a stopped watch reports nothing", async () => {
    await withFolder(async (folder) => {
        let settled = 0;
        const stop = watchSettled(folder, 50, () => {
            settled += 1;
        });
        stop();
        mkdirSync(join(folder, "1.0.0"));
        await Bun.sleep(300);
        expect(settled).toBe(0);
    });
});

test("a missing folder gives a watch that does nothing", () => {
    const stop = watchSettled(join(tmpdir(), "vera-package-watch-missing", "nothing"), 50, () => {
        throw new Error("not expected");
    });
    stop();
});
