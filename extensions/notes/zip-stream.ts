import { PortableFilePaths } from "./portable-paths.ts";

export interface ZipEntry {
    readonly path: string;
    readonly size: number;
    readonly body: ReadableStream<Uint8Array>;
}

const MAX_OUTPUT = 128 * 1024 * 1024;
const MAX_METADATA = 4 * 1024 * 1024;
const CHUNK = 64 * 1024;
const encoder = new TextEncoder();

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
    let crc = index;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    return crc >>> 0;
});

function header(size: number, signature: number): [Uint8Array, DataView] {
    const bytes = new Uint8Array(size);
    const view = new DataView(bytes.buffer);
    view.setUint32(0, signature, true);
    return [bytes, view];
}

function nameBytes(path: string): Uint8Array {
    if (!path || path.startsWith('/') || path.includes('\\') || /[\x00-\x1f\x7f]/.test(path)
        || path.split('/').some((part) => !part || part === '.' || part === '..')
        || /^[a-zA-Z]:/.test(path) || !path.isWellFormed()) {
        throw new Error('Invalid ZIP entry path');
    }
    const bytes = encoder.encode(path);
    if (bytes.length > 65535) throw new Error('ZIP entry name too long');
    return bytes;
}

export function zipStream(entries: AsyncIterable<ZipEntry>): ReadableStream<Uint8Array> {
    const iterator = entries[Symbol.asyncIterator]();
    let reader: { cancel(reason?: unknown): Promise<void> } | undefined;
    let cancelled = false;
    let iteratorDone = false;
    let cleanupStarted = false;
    const cleanup = async (reason: unknown) => {
        if (cleanupStarted) return;
        cleanupStarted = true;
        const pending: Promise<unknown>[] = [];
        if (reader) pending.push(reader.cancel(reason).catch(() => {}));
        if (!iteratorDone && iterator.return) pending.push(Promise.resolve(iterator.return()).catch(() => {}));
        await Promise.all(pending);
    };

    async function* generate(): AsyncGenerator<Uint8Array> {
        let offset = 0;
        let metadataSize = 0;
        const central: Uint8Array[] = [];
        const names = new PortableFilePaths();
        const emit = (bytes: Uint8Array): Uint8Array => {
            if (offset + bytes.length > MAX_OUTPUT) throw new Error('ZIP output limit exceeded');
            offset += bytes.length;
            return bytes;
        };
        try {
            while (!cancelled) {
                const next = await iterator.next();
                if (cancelled) return;
                if (next.done) { iteratorDone = true; break; }
                const entry = next.value;
                const name = nameBytes(entry.path);
                if (!names.add(entry.path)) {
                    await entry.body.cancel('Duplicate ZIP entry path').catch(() => {});
                    throw new Error('Duplicate ZIP entry path');
                }
                if (central.length >= 65535) throw new Error('ZIP entry count limit exceeded');
                if (!Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size > MAX_OUTPUT) {
                    throw new Error('Invalid ZIP entry size');
                }
                metadataSize += 46 + name.length;
                if (metadataSize > MAX_METADATA) throw new Error('ZIP metadata limit exceeded');
                if (offset + 30 + name.length + entry.size + 16 + metadataSize + 22 > MAX_OUTPUT) {
                    throw new Error('ZIP output limit exceeded');
                }
                const localOffset = offset;
                const [local, lv] = header(30 + name.length, 0x04034b50);
                lv.setUint16(4, 20, true);
                lv.setUint16(6, 0x0808, true);
                lv.setUint16(26, name.length, true);
                local.set(name, 30);
                const currentReader = entry.body.getReader();
                reader = currentReader;
                yield emit(local);
                let crc = 0xffffffff;
                let size = 0;
                while (!cancelled) {
                    const result = await currentReader.read();
                    if (cancelled) return;
                    if (result.done) break;
                    if (!(result.value instanceof Uint8Array)) throw new Error('Invalid ZIP entry body');
                    if (size + result.value.length > entry.size) throw new Error('ZIP entry size mismatch');
                    size += result.value.length;
                    for (let start = 0; start < result.value.length; start += CHUNK) {
                        const chunk = result.value.subarray(start, Math.min(start + CHUNK, result.value.length));
                        for (const byte of chunk) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255]!;
                        yield emit(chunk);
                    }
                }
                if (cancelled) return;
                if (size !== entry.size) throw new Error('ZIP entry size mismatch');
                currentReader.releaseLock();
                reader = undefined;
                crc = (crc ^ 0xffffffff) >>> 0;
                const [descriptor, dv] = header(16, 0x08074b50);
                dv.setUint32(4, crc, true);
                dv.setUint32(8, size, true);
                dv.setUint32(12, size, true);
                yield emit(descriptor);
                const [record, cv] = header(46 + name.length, 0x02014b50);
                cv.setUint16(4, 20, true);
                cv.setUint16(6, 20, true);
                cv.setUint16(8, 0x0808, true);
                cv.setUint32(16, crc, true);
                cv.setUint32(20, size, true);
                cv.setUint32(24, size, true);
                cv.setUint16(28, name.length, true);
                cv.setUint32(42, localOffset, true);
                record.set(name, 46);
                central.push(record);
            }
            if (cancelled) return;
            const centralOffset = offset;
            for (const record of central) yield emit(record);
            const [end, ev] = header(22, 0x06054b50);
            ev.setUint16(8, central.length, true);
            ev.setUint16(10, central.length, true);
            ev.setUint32(12, metadataSize, true);
            ev.setUint32(16, centralOffset, true);
            yield emit(end);
        } finally {
            if (!iteratorDone || reader) await cleanup('ZIP stream closed');
        }
    }

    const generator = generate();
    return new ReadableStream<Uint8Array>({
        async pull(controller) {
            try {
                const next = await generator.next();
                if (cancelled) return;
                if (next.done) controller.close();
                else controller.enqueue(next.value);
            } catch (error) {
                if (!cancelled) controller.error(error);
            }
        },
        async cancel(reason) {
            cancelled = true;
            await cleanup(reason);
            await generator.return(undefined);
        },
    }, { highWaterMark: 0 });
}
