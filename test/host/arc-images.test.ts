import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openHostArcStore } from "../../src/host/arc-store.ts";
import { createHostArcOwner } from "../../src/host/arc-lifecycle.ts";
import { executeHostArc } from "../../src/host/arc-operations.ts";

const PNG_BYTES = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("image bytes")]);

test("Arc images are stored beside arc.db and listed with the task", async () => {
    const home = mkdtempSync(join(tmpdir(), "arc-images-host-"));
    try {
        const path = join(home, "runtime", "arc.db");
        const defaults = async () => ({ account: "crow", place: "mbp" });
        const owner = createHostArcOwner(path, Promise.resolve(true), p => openHostArcStore(p, defaults));
        const stored = await executeHostArc(owner, { type: "arc_put_image", request_id: "put", data: PNG_BYTES.toString("base64") }, () => false);
        if (stored?.type !== "arc_result") throw new Error(`put_image failed: ${JSON.stringify(stored)}`);
        const name = (stored.result as { name: string }).name;
        const file = join(home, "runtime", "arc-images", name);
        expect(name).toMatch(/^[0-9a-f]{64}\.png$/);
        expect(existsSync(file)).toBe(true);

        const handle = await owner.get();
        const task = handle.store.createTask({ title: "Picture task", body: `Before ![](arc-image:${name})` });
        const got = await executeHostArc(owner, { type: "arc_get_task", request_id: "get", ref: task.id }, () => false);
        if (got?.type !== "arc_result") throw new Error(`get_task failed: ${JSON.stringify(got)}`);
        expect((got.result as { images: unknown }).images).toEqual([{ name, path: file }]);
        owner.close();
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});
