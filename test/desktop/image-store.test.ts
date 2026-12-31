import { expect, test } from "bun:test";

import { createImageStore, type ImageStore } from "../../clients/ui/src/images/imageStore.ts";

interface Sent {
    readonly requestId: string;
    readonly attachmentId: string;
}

const turn = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function connected(): { store: ImageStore; sent: Sent[]; send: (line: string) => void } {
    const sent: Sent[] = [];
    const send = (line: string): void => {
        const command = JSON.parse(line) as { request_id: string; attachment_id: string };
        sent.push({ requestId: command.request_id, attachmentId: command.attachment_id });
    };
    const store = createImageStore(async (url) => `small:${url}`);
    store.connect(send);
    return { store, sent, send };
}

function answer(store: ImageStore, request: Sent): void {
    store.receive({ type: "image_attachment", requestId: request.requestId, attachmentId: request.attachmentId, mediaType: "image/png", dataBase64: "AA" });
}

test("@core at most four reads are asked for at once and the rest follow as replies arrive", async () => {
    const { store, sent } = connected();
    for (let index = 0; index < 6; index += 1) store.want(`att-${index}`);
    expect(sent.map((request) => request.attachmentId)).toEqual(["att-0", "att-1", "att-2", "att-3"]);
    answer(store, sent[0]!);
    await turn();
    expect(sent).toHaveLength(5);
    expect(store.thumbnail("att-0")).toEqual({ kind: "ready", url: "small:data:image/png;base64,AA" });
});

test("@core one read serves the thumbnail and the large view, and a released image is not asked for", async () => {
    const { store, sent } = connected();
    const full: (string | undefined)[] = [];
    for (let index = 0; index < 4; index += 1) store.want(`att-${index}`);
    store.read("att-0", (url) => { full.push(url); });
    const release = store.want("att-late");
    release();
    for (const request of [...sent]) answer(store, request);
    await turn();
    expect(sent).toHaveLength(4);
    expect(full).toEqual(["data:image/png;base64,AA"]);
});

test("@core a busy reply is asked again and a lost connection asks again on the next one", async () => {
    const { store, sent, send } = connected();
    store.want("att-a");
    store.receive({ type: "image_attachment_read_failed", requestId: sent[0]!.requestId, reason: "busy" });
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(sent).toHaveLength(2);
    store.disconnect();
    store.connect(send);
    expect(sent).toHaveLength(3);
    store.receive({ type: "image_attachment_read_failed", requestId: sent[2]!.requestId, reason: "missing_file" });
    await turn();
    expect(store.thumbnail("att-a")).toEqual({ kind: "failed" });
});
