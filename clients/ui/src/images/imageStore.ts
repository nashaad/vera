import { readImageAttachmentRequest, type SessionMessage } from "../session/wire.ts";

// The host answers more reads than this on one connection with "busy".
const MAX_IN_FLIGHT = 4;
const MAX_THUMBNAILS = 200;
const BUSY_RETRY_MS = 200;

export type Thumbnail = { readonly kind: "ready"; readonly url: string } | { readonly kind: "failed" };

// Receives the image as a data URL, or nothing when it cannot be read.
type Waiter = (url: string | undefined) => void | Promise<void>;

export interface ImageStore {
    readonly connect: (send: (line: string) => void) => void;
    readonly disconnect: () => void;
    // True when the message was an image read reply.
    readonly receive: (message: SessionMessage) => boolean;
    // Returns the cancel for a reader that no longer wants the image.
    readonly read: (attachmentId: string, waiter: Waiter) => () => void;
    // Keeps a thumbnail wanted until the returned release is called.
    readonly want: (attachmentId: string) => () => void;
    readonly thumbnail: (attachmentId: string) => Thumbnail | undefined;
    readonly subscribe: (listener: () => void) => () => void;
}

let storeCount = 0;

export function createImageStore(shrink: (url: string) => Promise<string | undefined>): ImageStore {
    storeCount += 1;
    const prefix = `desktop-image-${Date.now().toString(36)}-${storeCount}`;
    let requestCount = 0;
    let send: ((line: string) => void) | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    // Waiting to be asked for, oldest first. Each id is in `queued`, `asked` or `finishing`, never two.
    const queued = new Map<string, Set<Waiter>>();
    const asked = new Map<string, { readonly attachmentId: string; readonly waiters: Set<Waiter> }>();
    // Replies still being turned into thumbnails; they hold their slot so few large images stay in memory.
    const finishing = new Map<string, Set<Waiter>>();
    const thumbnails = new Map<string, Thumbnail>();
    const wanted = new Map<string, { count: number; cancel: () => void }>();
    const listeners = new Set<() => void>();

    function pump(): void {
        if (retry !== undefined) return;
        for (const [attachmentId, waiters] of queued) {
            if (send === undefined || asked.size + finishing.size >= MAX_IN_FLIGHT) return;
            requestCount += 1;
            const requestId = `${prefix}-${requestCount}`;
            try {
                send(readImageAttachmentRequest(requestId, attachmentId));
            } catch {
                // The watch was released; the next connect asks again.
                return;
            }
            queued.delete(attachmentId);
            asked.set(requestId, { attachmentId, waiters });
        }
    }

    async function finish(attachmentId: string, waiters: Set<Waiter>, url: string | undefined): Promise<void> {
        finishing.set(attachmentId, waiters);
        try {
            await Promise.all([...waiters].map((waiter) => waiter(url)));
        } finally {
            finishing.delete(attachmentId);
            pump();
        }
    }

    function read(attachmentId: string, waiter: Waiter): () => void {
        const sent = [...asked.values()].find((entry) => entry.attachmentId === attachmentId);
        let waiters = sent?.waiters ?? queued.get(attachmentId);
        if (waiters === undefined) {
            waiters = new Set();
            queued.set(attachmentId, waiters);
        }
        waiters.add(waiter);
        pump();
        return () => {
            waiters.delete(waiter);
            if (waiters.size === 0 && queued.get(attachmentId) === waiters) queued.delete(attachmentId);
        };
    }

    function keep(attachmentId: string, thumbnail: Thumbnail): void {
        thumbnails.delete(attachmentId);
        thumbnails.set(attachmentId, thumbnail);
        for (const id of thumbnails.keys()) {
            if (thumbnails.size <= MAX_THUMBNAILS) break;
            if (!wanted.has(id)) thumbnails.delete(id);
        }
        for (const listener of listeners) listener();
    }

    function want(attachmentId: string): () => void {
        let entry = wanted.get(attachmentId);
        if (entry === undefined) {
            entry = { count: 0, cancel: () => {} };
            wanted.set(attachmentId, entry);
            const cached = thumbnails.get(attachmentId);
            if (cached !== undefined) keep(attachmentId, cached);
            else {
                entry.cancel = read(attachmentId, async (url) => {
                    const small = url === undefined ? undefined : await shrink(url);
                    keep(attachmentId, small === undefined ? { kind: "failed" } : { kind: "ready", url: small });
                });
            }
        }
        entry.count += 1;
        return () => {
            entry.count -= 1;
            if (entry.count > 0) return;
            entry.cancel();
            wanted.delete(attachmentId);
        };
    }

    return {
        connect(next) {
            send = next;
            pump();
        },
        disconnect() {
            send = undefined;
            clearTimeout(retry);
            retry = undefined;
            // Their replies will not arrive, so they go back in the queue.
            for (const { attachmentId, waiters } of asked.values()) queued.set(attachmentId, waiters);
            asked.clear();
        },
        receive(message) {
            if (message.type !== "image_attachment" && message.type !== "image_attachment_read_failed") return false;
            const entry = asked.get(message.requestId);
            if (entry === undefined) return true;
            asked.delete(message.requestId);
            if (message.type === "image_attachment") {
                void finish(entry.attachmentId, entry.waiters, `data:${message.mediaType};base64,${message.dataBase64}`);
            } else if (message.reason === "busy") {
                queued.set(entry.attachmentId, entry.waiters);
                retry ??= setTimeout(() => {
                    retry = undefined;
                    pump();
                }, BUSY_RETRY_MS);
            } else {
                void finish(entry.attachmentId, entry.waiters, undefined);
            }
            return true;
        },
        read,
        want,
        thumbnail: (attachmentId) => thumbnails.get(attachmentId),
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
}
