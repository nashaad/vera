import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { arcImageReferences, openArcStore, runArcOperation } from "../src/index.ts";
import type { ArcOperationPorts } from "../src/index.ts";
import { MAX_ARC_GIF_BYTES, MAX_ARC_IMAGE_BYTES } from "../src/images.ts";
import type { ArcImageStored } from "../src/images.ts";

const dirs: string[] = [];
const PNG_HEADER = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const GIF_HEADER = [...new TextEncoder().encode("GIF89a")];
const JPEG_HEADER = [0xff, 0xd8, 0xff, 0xe0];

afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup() {
    const directory = mkdtempSync(join(tmpdir(), "arc-images-"));
    dirs.push(directory);
    const store = openArcStore({ path: ":memory:", account: "nash", place: "mbp" });
    const ports: ArcOperationPorts = {
        store: () => store,
        identity: () => ({ account: "nash", place: "mbp" }),
        imageDirectory: join(directory, "arc-images"),
    };
    return { ports, imageDirectory: ports.imageDirectory!, store };
}

function bytesOf(head: number[], size: number): Uint8Array {
    const bytes = new Uint8Array(size);
    bytes.set(head);
    for (let index = head.length; index < size; index++) bytes[index] = (index * 31) & 0xff;
    return bytes;
}

function base64(bytes: Uint8Array): string {
    return Buffer.from(bytes).toString("base64");
}

test("@core arc images store a picture by content and read it back as a data URL", () => {
    const { ports, imageDirectory } = setup();
    const bytes = bytesOf(PNG_HEADER, 300);
    const stored = runArcOperation(ports, "put_image", { data: base64(bytes) }) as ArcImageStored;
    expect(stored).toEqual({ name: stored.name as string, mime: "image/png", size: 300 });
    expect(stored.name).toMatch(/^[0-9a-f]{64}\.png$/);
    expect(existsSync(join(imageDirectory, stored.name))).toBe(true);

    const read = runArcOperation(ports, "get_image", { name: stored.name });
    expect(read).toEqual({
        name: stored.name,
        mime: "image/png",
        dataUrl: `data:image/png;base64,${base64(bytes)}`,
    });
});

test("@core arc images dedupe identical bytes to one file", () => {
    const { ports, imageDirectory } = setup();
    const bytes = bytesOf(JPEG_HEADER, 500);
    const first = runArcOperation(ports, "put_image", { data: base64(bytes) }) as { name: string };
    const second = runArcOperation(ports, "put_image", { data: base64(bytes) }) as { name: string };
    expect(second.name).toBe(first.name);
    expect(first.name).toMatch(/\.jpg$/);
    expect(readdirSync(imageDirectory)).toEqual([first.name]);
});

test("@core arc images sniff content, not the declared form, and refuse SVG and other types", () => {
    const { ports } = setup();
    const svg = new TextEncoder().encode("<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>");
    expect(runArcOperation(ports, "put_image", { data: base64(svg) })).toMatchObject({ code: "invalid_request" });
    expect(runArcOperation(ports, "put_image", { data: base64(new TextEncoder().encode("hello!!!")) })).toMatchObject({ code: "invalid_request" });
    expect(runArcOperation(ports, "put_image", { data: base64(new Uint8Array(0)) })).toMatchObject({ code: "invalid_request" });
});

test("@core arc images enforce the 1 MiB and 500 KB GIF caps", () => {
    const { ports } = setup();
    const atCap = bytesOf(PNG_HEADER, MAX_ARC_IMAGE_BYTES);
    expect(runArcOperation(ports, "put_image", { data: base64(atCap) })).toMatchObject({ mime: "image/png", size: MAX_ARC_IMAGE_BYTES });
    const over = bytesOf(PNG_HEADER, MAX_ARC_IMAGE_BYTES + 1);
    expect(runArcOperation(ports, "put_image", { data: base64(over) })).toMatchObject({ code: "too_large" });
    const gif = bytesOf(GIF_HEADER, MAX_ARC_GIF_BYTES + 1);
    expect(runArcOperation(ports, "put_image", { data: base64(gif) })).toMatchObject({ code: "too_large" });
    const smallGif = bytesOf(GIF_HEADER, MAX_ARC_GIF_BYTES);
    expect(runArcOperation(ports, "put_image", { data: base64(smallGif) })).toMatchObject({ mime: "image/gif" });
});

test("@core arc images reject malformed base64 before decoding", () => {
    const { ports } = setup();
    expect(runArcOperation(ports, "put_image", { data: "abc" })).toMatchObject({ code: "invalid_request" });
    expect(runArcOperation(ports, "put_image", { data: "ab$d" })).toMatchObject({ code: "invalid_request" });
    expect(runArcOperation(ports, "put_image", { data: "A".repeat(4 * Math.ceil(MAX_ARC_IMAGE_BYTES / 3) + 4) })).toMatchObject({ code: "too_large" });
    expect(runArcOperation(ports, "put_image", { data: 7 as unknown as string })).toMatchObject({ code: "invalid_request" });
});

test("@core arc images accept only names this store writes", () => {
    const { ports, imageDirectory } = setup();
    const hash = "a".repeat(64);
    for (const name of ["../secret.png", `${hash}/../../x.png`, `${hash.toUpperCase()}.png`, `${hash}.svg`, `${hash}.png.exe`, `${hash}`, "", `/${hash}.png`]) {
        expect(runArcOperation(ports, "get_image", { name })).toMatchObject({ code: "invalid_request" });
    }
    expect(runArcOperation(ports, "get_image", { name: `${hash}.png` })).toBeNull();
    expect(existsSync(imageDirectory)).toBe(false);
});

test("@core arc images return null for a file whose content does not match its name", () => {
    const { ports, imageDirectory } = setup();
    const stored = runArcOperation(ports, "put_image", { data: base64(bytesOf(PNG_HEADER, 64)) }) as { name: string };
    const { writeFileSync } = require("node:fs") as typeof import("node:fs");
    const forged = `${"b".repeat(64)}.png`;
    writeFileSync(join(imageDirectory, forged), "not an image");
    expect(runArcOperation(ports, "get_image", { name: forged })).toBeNull();
    expect(runArcOperation(ports, "get_image", { name: stored.name })).not.toBeNull();
});

test("@core arc images are unavailable without an image directory", () => {
    const store = openArcStore({ path: ":memory:", account: "nash", place: "mbp" });
    const ports: ArcOperationPorts = { store: () => store, identity: () => ({ account: "nash", place: "mbp" }) };
    expect(runArcOperation(ports, "put_image", { data: base64(bytesOf(PNG_HEADER, 64)) })).toMatchObject({ code: "unavailable" });
});

test("@core arc image references in a body are unique and must be well formed", () => {
    const hash = "c".repeat(64);
    const body = `Intro ![](arc-image:${hash}.png) and ![alt](arc-image:${hash}.png)\n![x](arc-image:../escape.png) ![y](arc-image:${hash}.svg)\n![z](arc-image:${"d".repeat(64)}.webp)`;
    expect(arcImageReferences(body)).toEqual([`${hash}.png`, `${"d".repeat(64)}.webp`]);
});
