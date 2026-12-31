import type {
    SessionImageAttachmentMetadata,
    SessionStore,
} from "../store/session-store.ts";
import {
    IMAGE_ATTACHMENT_LIMITS,
    validateImageBytes,
    type ImageMediaType,
    type ImageValidationLimits,
    type InspectImageBytes,
} from "./image.ts";
import { inspectImageWithSharp } from "./sharp-image-inspector.ts";
import {
    AttachmentStore,
    type StoredImageAttachment,
} from "./store.ts";
import type {
    ImageContent,
    ModelInputMessage,
    ModelMessage,
} from "../model/types.ts";
import type { AttachmentNameLookup } from "../engine/protocol.ts";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";

export class ImageAttachmentService {
    private readonly limits: ImageValidationLimits;
    private readonly files: AttachmentStore;

    constructor(
        private readonly session: SessionStore,
        limits: ImageValidationLimits,
        private readonly inspect: InspectImageBytes = inspectImageWithSharp,
    ) {
        this.limits = copyLimits(limits);
        this.files = new AttachmentStore(session.path);
    }

    async attach(
        data: Uint8Array,
        sourceName: string,
        signal?: AbortSignal,
        source?: string,
    ): Promise<StoredImageAttachment> {
        const snapshot = copyBytes(data);
        const validated = await validateImageBytes(
            snapshot,
            this.limits,
            this.inspect,
        );
        signal?.throwIfAborted();
        const stored = await this.files.saveImage(
            snapshot,
            validated,
            sourceName,
            source,
        );
        signal?.throwIfAborted();
        return this.session.appendAttachment(stored);
    }

    async attachFile(
        path: string,
        signal?: AbortSignal,
        sourcePath?: string,
    ): Promise<StoredImageAttachment> {
        const selectedPath = resolveSelectedPath(path, this.session.header.cwd);
        const source = sourcePath === undefined
            ? selectedPath
            : resolveSelectedPath(sourcePath, this.session.header.cwd);
        signal?.throwIfAborted();
        const file = await open(selectedPath, "r");
        try {
            const info = await file.stat();
            if (!info.isFile()) {
                throw new Error("Image attachment must be a regular file");
            }
            if (info.size > this.limits.maxBytes) {
                throw new Error(
                    `Image is ${info.size} bytes; maximum is ${this.limits.maxBytes}`,
                );
            }
            const buffer = new Uint8Array(this.limits.maxBytes + 1);
            let offset = 0;
            while (offset < buffer.length) {
                signal?.throwIfAborted();
                const { bytesRead } = await file.read(
                    buffer,
                    offset,
                    buffer.length - offset,
                    offset,
                );
                if (bytesRead === 0) break;
                offset += bytesRead;
            }
            if (offset > this.limits.maxBytes) {
                throw new Error(
                    `Image exceeds the maximum of ${this.limits.maxBytes} bytes`,
                );
            }
            signal?.throwIfAborted();
            return this.attach(
                buffer.subarray(0, offset),
                basename(source),
                signal,
                source,
            );
        } finally {
            await file.close();
        }
    }

    async readContent(attachmentId: string): Promise<ImageContent> {
        return readSessionImageContent(this.session, attachmentId);
    }
}

function resolveSelectedPath(path: string, workspace: string): string {
    const expanded = path === "~" ? homedir()
        : path.startsWith("~/") ? join(homedir(), path.slice(2))
        : path;
    return isAbsolute(expanded) ? expanded : resolve(workspace, expanded);
}

// What a turn needs to attach tool images to a session and send them back to the model.
export function sessionImages(session: SessionStore) {
    const service = new ImageAttachmentService(session, IMAGE_ATTACHMENT_LIMITS);
    return {
        attachToolImage: async (path: string, signal: AbortSignal) =>
            (await service.attachFile(path, signal)).id,
        readImageContent: (attachmentId: string) => service.readContent(attachmentId),
        imageSource: sessionAttachmentSource(session),
    };
}

export function sessionAttachmentName(
    session: SessionStore,
): AttachmentNameLookup {
    return (id) => session.attachmentRecords().find(
        (record) => record.id === id,
    )?.name;
}

export function sessionAttachmentSource(
    session: SessionStore,
): AttachmentNameLookup {
    return (id) => session.attachmentRecords().find(
        (record) => record.id === id,
    )?.source;
}

export function imageSourceText(source: string): string {
    return `[Image source: ${source}]`;
}

export async function readSessionImageContent(
    session: SessionStore,
    attachmentId: string,
): Promise<ImageContent> {
    const attachment = session.attachmentRecords().find(
        (candidate) => candidate.id === attachmentId,
    );
    if (attachment === undefined) {
        throw new Error(`Image attachment ${attachmentId} is not in this session`);
    }
    return {
        type: "image",
        mediaType: attachment.mediaType,
        data: await new AttachmentStore(session.path).readImage(attachment),
    };
}

export type ImageReadFailureReason =
    | "not_found"
    | "missing_file"
    | "too_large"
    | "unavailable";

export type ImageReadResult =
    | { readonly kind: "image"; readonly mediaType: ImageMediaType; readonly data: Uint8Array }
    | { readonly kind: ImageReadFailureReason };

// For clients that draw an image. Every failure is a result, never a throw.
export async function readSessionImage(
    session: SessionStore,
    attachmentId: string,
    maxBytes: number = IMAGE_ATTACHMENT_LIMITS.maxBytes,
): Promise<ImageReadResult> {
    try {
        const attachment = session.attachmentRecords().find(
            (candidate) => candidate.id === attachmentId,
        );
        if (attachment === undefined) return { kind: "not_found" };
        if (attachment.bytes > maxBytes) return { kind: "too_large" };
        const data = await new AttachmentStore(session.path).readImage(attachment);
        return { kind: "image", mediaType: attachment.mediaType, data };
    } catch (error) {
        const missing = error instanceof Error && "code" in error && error.code === "ENOENT";
        return { kind: missing ? "missing_file" : "unavailable" };
    }
}

export const OMITTED_IMAGE_TEXT =
    "[image omitted: the active model does not read images]";

export async function hydrateImageAttachments(
    messages: readonly ModelMessage[],
    readImage: (attachmentId: string) => Promise<ImageContent>,
    cache: Map<string, ImageContent> = new Map(),
    omitImages = false,
    imageSource: (attachmentId: string) => string | undefined = () => undefined,
): Promise<ModelInputMessage[]> {
    const hydrated: ModelInputMessage[] = [];
    for (const message of messages) {
        if (message.role !== "user") {
            hydrated.push(message);
            continue;
        }
        const content = [];
        for (const block of message.content) {
            if (block.type === "text") {
                content.push(block);
                continue;
            }
            const source = imageSource(block.attachmentId);
            if (source !== undefined) {
                content.push({ type: "text" as const, text: imageSourceText(source) });
            }
            if (omitImages) {
                content.push({ type: "text" as const, text: OMITTED_IMAGE_TEXT });
                continue;
            }
            let image = cache.get(block.attachmentId);
            if (image === undefined) {
                image = await readImage(block.attachmentId);
                cache.set(block.attachmentId, image);
            }
            content.push(image);
        }
        hydrated.push({ ...message, content });
    }
    return hydrated;
}

function copyLimits(limits: ImageValidationLimits): ImageValidationLimits {
    const copy = {
        maxBytes: limits.maxBytes,
        maxWidth: limits.maxWidth,
        maxHeight: limits.maxHeight,
    };
    for (const [name, value] of Object.entries(copy)) {
        if (!Number.isSafeInteger(value) || value <= 0) {
            throw new Error(`${name} must be a positive integer`);
        }
    }
    return copy;
}

function copyBytes(data: Uint8Array): Uint8Array {
    const getter = Object.getOwnPropertyDescriptor(
        Object.getPrototypeOf(Uint8Array.prototype) as object,
        "byteLength",
    )?.get;
    if (getter === undefined) throw new Error("Uint8Array byte length is unavailable");
    try {
        const copy = new Uint8Array(getter.call(data) as number);
        copy.set(data);
        return copy;
    } catch {
        throw new TypeError("Image data must be a Uint8Array");
    }
}
