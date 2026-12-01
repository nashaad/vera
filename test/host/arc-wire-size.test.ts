import { expect, test } from "bun:test";
import { MAX_FRAME_BYTES } from "../../src/host/connection.ts";
import { createHostArcOwner } from "../../src/host/arc-lifecycle.ts";
import type { HostArcDatabase } from "../../src/host/arc-store.ts";
import { executeHostArc } from "../../src/host/arc-operations.ts";

test("@core Arc rejects an oversized UTF-8 response rather than truncating it", async () => {
    const handle = {
        account: "local", place: "one", close() {},
        store: { getTask: () => ({ body: "é".repeat(MAX_FRAME_BYTES / 2) }) },
    } as unknown as HostArcDatabase;
    const owner = createHostArcOwner("unused", Promise.resolve(true), () => handle);
    try {
        const response = await executeHostArc(owner, { type: "arc_get_task", request_id: "size", ref: "one-1" }, () => false);
        expect(response).toMatchObject({ type: "arc_failed", request_id: "size", operation: "arc_get_task", code: "result_too_large" });
    } finally { owner.close(); }
});
