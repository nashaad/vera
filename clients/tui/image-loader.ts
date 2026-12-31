// Fetches attached images and keeps small copies, within fixed limits.

import { IMAGE_ATTACHMENT_LIMITS } from "../../src/attachments/image.ts";
import { HOST_CAPABILITY_AGENT_IMAGE_READ } from "../../src/host/capabilities.ts";
import type { TuiAgentClient } from "./agent-client.ts";

export type TuiImageSource = Pick<TuiAgentClient, "supportsHostCapability" | "readImageAttachment">;

export const TUI_IMAGE_READ_LIMIT = 4;
export const TUI_THUMBNAIL_CACHE_COUNT = 48;
export const TUI_THUMBNAIL_CACHE_BYTES = 8 * 1_024 * 1_024;
const THUMBNAIL_PIXELS = 320;
const FULL_PIXELS = 1_600;

interface PendingThumbnail {
    readonly wanted: (() => boolean)[];
    readonly result: Promise<Buffer | undefined>;
}

export function tuiImageSourceCanRead(source: TuiImageSource): boolean {
    return source.readImageAttachment !== undefined
        && source.supportsHostCapability?.(HOST_CAPABILITY_AGENT_IMAGE_READ) === true;
}

export class TuiImageLoader {
    private readonly cache = new Map<string, Buffer>();
    private cachedBytes = 0;
    private readonly pending = new Map<string, PendingThumbnail>();
    private readonly waiting: (() => void)[] = [];
    private active = 0;
    private readonly abort = new AbortController();

    /** Resolves undefined when the image cannot be shown or nothing wants it any more. */
    thumbnail(source: TuiImageSource, id: string, wanted: () => boolean): Promise<Buffer | undefined> {
        const cached = this.cache.get(id);
        if (cached !== undefined) {
            this.cache.delete(id);
            this.cache.set(id, cached);
            return Promise.resolve(cached);
        }
        const current = this.pending.get(id);
        if (current !== undefined) {
            current.wanted.push(wanted);
            return current.result;
        }
        const waiters = [wanted];
        const result = this.read(source, id, THUMBNAIL_PIXELS, () => waiters.some((item) => item()))
            .then((bytes) => {
                if (bytes !== undefined) this.remember(id, bytes);
                return bytes;
            })
            .finally(() => this.pending.delete(id));
        this.pending.set(id, { wanted: waiters, result });
        return result;
    }

    /** A screen-sized copy for the large view. It is not cached. */
    full(source: TuiImageSource, id: string, wanted: () => boolean): Promise<Buffer | undefined> {
        return this.read(source, id, FULL_PIXELS, wanted);
    }

    cacheSize(): { readonly count: number; readonly bytes: number } {
        return { count: this.cache.size, bytes: this.cachedBytes };
    }

    dispose(): void {
        this.abort.abort();
        this.cache.clear();
        this.cachedBytes = 0;
    }

    private async read(
        source: TuiImageSource,
        id: string,
        pixels: number,
        wanted: () => boolean,
    ): Promise<Buffer | undefined> {
        await this.takeSlot();
        try {
            if (this.abort.signal.aborted || !wanted() || !tuiImageSourceCanRead(source)) return undefined;
            const image = await source.readImageAttachment!(id, this.abort.signal);
            const bytes = Buffer.from(image.dataBase64, "base64");
            if (bytes.length > IMAGE_ATTACHMENT_LIMITS.maxBytes) return undefined;
            return await shrink(bytes, pixels);
        } catch {
            // The text label stays; a later view of the same image asks again.
            return undefined;
        } finally {
            this.releaseSlot();
        }
    }

    private takeSlot(): Promise<void> {
        if (this.active < TUI_IMAGE_READ_LIMIT) {
            this.active += 1;
            return Promise.resolve();
        }
        return new Promise((resolve) => this.waiting.push(resolve));
    }

    private releaseSlot(): void {
        const next = this.waiting.shift();
        if (next === undefined) this.active -= 1;
        else next();
    }

    private remember(id: string, bytes: Buffer): void {
        this.cache.set(id, bytes);
        this.cachedBytes += bytes.length;
        for (const [oldest, value] of this.cache) {
            if (this.cache.size <= TUI_THUMBNAIL_CACHE_COUNT && this.cachedBytes <= TUI_THUMBNAIL_CACHE_BYTES) return;
            this.cache.delete(oldest);
            this.cachedBytes -= value.length;
        }
    }
}

async function shrink(bytes: Buffer, pixels: number): Promise<Buffer> {
    const sharp = (await import("sharp")).default;
    return sharp(bytes, { animated: false, pages: 1 })
        .rotate()
        .resize({ width: pixels, height: pixels, fit: "inside", withoutEnlargement: true })
        .png()
        .toBuffer();
}
