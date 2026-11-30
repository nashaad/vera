import { describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zipStream, type ZipEntry } from '../../../extensions/notes/zip-stream';

function entry(path: string, bytes: Uint8Array, size = bytes.length): ZipEntry {
    return { path, size, body: new ReadableStream({ start(c) { c.enqueue(bytes); c.close(); } }) };
}

async function* entries(...values: ZipEntry[]): AsyncGenerator<ZipEntry> {
    yield* values;
}

async function collect(values: AsyncIterable<ZipEntry>): Promise<Uint8Array> {
    return new Uint8Array(await new Response(zipStream(values)).arrayBuffer());
}

describe('zipStream', () => {
    test('writes files readable by a standard ZIP decoder with CRC and descriptors', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'notes-zip-'));
        try {
            const binary = Uint8Array.from([0, 255, 1, 128, 10]);
            const text = new TextEncoder().encode('hello 🌍');
            const archive = await collect(entries(entry('nested/é.txt', text), entry('binary.bin', binary), entry('empty', new Uint8Array())));
            const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
            expect(view.getUint32(0, true)).toBe(0x04034b50);
            expect(view.getUint16(6, true)).toBe(0x0808);
            expect(view.getUint16(8, true)).toBe(0);
            expect(view.getUint32(archive.length - 22, true)).toBe(0x06054b50);
            expect(view.getUint16(archive.length - 12, true)).toBe(3);
            const path = join(dir, 'archive.zip');
            await writeFile(path, archive);
            const proc = Bun.spawn(['python3', '-c', 'import sys, zipfile; z = zipfile.ZipFile(sys.argv[1]); z.extractall(sys.argv[2]); assert z.testzip() is None', path, join(dir, 'out')], { stdout: 'pipe', stderr: 'pipe' });
            const error = await new Response(proc.stderr).text();
            expect([await proc.exited, error]).toEqual([0, '']);
            expect(new Uint8Array(await readFile(join(dir, 'out/nested/é.txt')))).toEqual(text);
            expect(new Uint8Array(await readFile(join(dir, 'out/binary.bin')))).toEqual(binary);
            expect((await readFile(join(dir, 'out/empty'))).length).toBe(0);
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    test('rejects unsafe, malformed, duplicate and oversized names', async () => {
        for (const name of ['', '../x', 'a/../x', '/x', 'a//b', 'a\\b', 'C:x', 'a/./b', 'x\0y', '\ud800', 'x'.repeat(65536)]) {
            await expect(collect(entries(entry(name, new Uint8Array())))).rejects.toThrow();
        }
        await expect(collect(entries(entry('a', new Uint8Array()), entry('a', new Uint8Array())))).rejects.toThrow('Duplicate');
    });

    test('rejects portable file collisions in either order', async () => {
        for (const [a, b] of [['A.png', 'a.png'], ['é.png', 'e\u0301.png'], ['a.png', 'a.png/b.png'], ['a.png/b.png', 'a.png']] as const) {
            await expect(collect(entries(entry(a, new Uint8Array()), entry(b, new Uint8Array())))).rejects.toThrow('Duplicate');
        }
        await expect(collect(entries(entry('dir/a.png', new Uint8Array()), entry('dir/b.png', new Uint8Array())))).resolves.toBeInstanceOf(Uint8Array);
    });

    test('cancels the rejected colliding entry body', async () => {
        let cancelled = false;
        const body = new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } });
        await expect(collect(entries(entry('A.png', new Uint8Array()), { path: 'a.png', size: 0, body }))).rejects.toThrow('Duplicate');
        expect(cancelled).toBe(true);
    });

    test('rejects mismatched and excessive sizes', async () => {
        await expect(collect(entries(entry('a', Uint8Array.of(1), 0)))).rejects.toThrow('size mismatch');
        await expect(collect(entries(entry('a', Uint8Array.of(1), 2)))).rejects.toThrow('size mismatch');
        await expect(collect(entries(entry('a', new Uint8Array(), 128 * 1024 * 1024 + 1)))).rejects.toThrow();
        await expect(collect(entries(entry('a', new Uint8Array(), 128 * 1024 * 1024)))).rejects.toThrow('output limit');
    });

    test('bounds metadata', async () => {
        async function* many() {
            for (let i = 0; i < 100; i++) yield entry(`${i}-${'x'.repeat(50000)}`, new Uint8Array());
        }
        await expect(collect(many())).rejects.toThrow('metadata limit');
    });

    test('splits large input chunks and reads on demand', async () => {
        let reads = 0;
        const body = new ReadableStream<Uint8Array>({
            pull(c) { reads++; c.enqueue(new Uint8Array(200000)); c.close(); },
        }, { highWaterMark: 0 });
        const reader = zipStream(entries({ path: 'a', size: 200000, body })).getReader();
        expect(reads).toBe(0);
        await reader.read();
        expect(reads).toBe(0);
        for (let i = 0; i < 4; i++) {
            const part = await reader.read();
            expect(part.value!.length).toBeLessThanOrEqual(65536);
        }
        expect(reads).toBe(1);
        await reader.cancel();
    });

    test('cancels the active source and iterator', async () => {
        let sourceCancelled = false;
        let iteratorClosed = false;
        const body = new ReadableStream<Uint8Array>({
            pull() { return new Promise(() => {}); },
            cancel() { sourceCancelled = true; },
        }, { highWaterMark: 0 });
        async function* source() {
            try { yield { path: 'a', size: 1, body }; }
            finally { iteratorClosed = true; }
        }
        const reader = zipStream(source()).getReader();
        await reader.read();
        const pending = reader.read();
        await Promise.resolve();
        await reader.cancel('stop');
        await pending;
        expect(sourceCancelled).toBe(true);
        expect(iteratorClosed).toBe(true);
    });
});
