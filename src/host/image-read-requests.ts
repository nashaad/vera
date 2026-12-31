import type { ImageMediaType } from "../attachments/image.ts";
import type { ImageReadFailureReason } from "../attachments/service.ts";

export const MAX_PENDING_IMAGE_READS = 4;

export interface ImageAttachmentBytes {
    readonly mediaType: ImageMediaType;
    readonly dataBase64: string;
}

export type ImageReadRequestFailureReason = ImageReadFailureReason | "busy";

export class ImageReadRequestError extends Error {
    constructor(readonly reason: ImageReadRequestFailureReason) {
        super(`Image could not be read: ${reason}`);
        this.name = "ImageReadRequestError";
    }
}

interface PendingImageRead {
    readonly resolve: (image: ImageAttachmentBytes) => void;
    readonly reject: (error: Error) => void;
}

/** The image reads one attachment is waiting on. */
export class ImageReadRequests {
    private readonly pending = new Map<string, PendingImageRead>();
    private nextId = 1;

    get size(): number {
        return this.pending.size;
    }

    start(
        send: (requestId: string) => Promise<void>,
        signal?: AbortSignal,
    ): Promise<ImageAttachmentBytes> {
        if (this.pending.size >= MAX_PENDING_IMAGE_READS) {
            return Promise.reject(new ImageReadRequestError("busy"));
        }
        if (signal?.aborted === true) {
            return Promise.reject(new Error("Image read was aborted"));
        }
        const requestId = `image-read-${this.nextId}`;
        this.nextId += 1;
        return new Promise((resolve, reject) => {
            const abort = (): void => this.take(requestId)?.reject(new Error("Image read was aborted"));
            const settled = (): void => signal?.removeEventListener("abort", abort);
            this.pending.set(requestId, {
                resolve: (image) => { settled(); resolve(image); },
                reject: (error) => { settled(); reject(error); },
            });
            signal?.addEventListener("abort", abort, { once: true });
            send(requestId).catch((error: unknown) => {
                this.take(requestId)?.reject(error instanceof Error ? error : new Error(String(error)));
            });
        });
    }

    /** True when the frame is an image reply. A late reply to an aborted read is dropped. */
    receive(value: unknown): boolean {
        if (typeof value !== "object" || value === null) return false;
        const reply = value as Record<string, unknown>;
        if (reply.type !== "image_attachment" && reply.type !== "image_attachment_read_failed") {
            return false;
        }
        const pending = typeof reply.request_id === "string" ? this.take(reply.request_id) : undefined;
        if (pending === undefined) return true;
        if (reply.type === "image_attachment_read_failed") {
            pending.reject(new ImageReadRequestError(failureReason(reply.reason)));
        } else if (isMediaType(reply.media_type) && typeof reply.data_base64 === "string") {
            pending.resolve({ mediaType: reply.media_type, dataBase64: reply.data_base64 });
        } else {
            pending.reject(new ImageReadRequestError("unavailable"));
        }
        return true;
    }

    failAll(error: Error): void {
        for (const requestId of [...this.pending.keys()]) {
            this.take(requestId)?.reject(error);
        }
    }

    private take(requestId: string): PendingImageRead | undefined {
        const pending = this.pending.get(requestId);
        this.pending.delete(requestId);
        return pending;
    }
}

function failureReason(value: unknown): ImageReadRequestFailureReason {
    return value === "not_found" || value === "missing_file" || value === "too_large" || value === "busy"
        ? value
        : "unavailable";
}

function isMediaType(value: unknown): value is ImageMediaType {
    return value === "image/png" || value === "image/jpeg" || value === "image/gif" || value === "image/webp";
}
