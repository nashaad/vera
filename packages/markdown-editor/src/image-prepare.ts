// Turns a picked image into the bytes the Notes host accepts. Browser APIs only.
// Raster images are re-encoded as WebP; animated GIFs are kept whole when small enough.

// Source bytes are only held long enough to decode; the stored result is capped by MAX_STORED_BYTES.
export const MAX_SOURCE_BYTES = 100 * 1024 * 1024;
export const MAX_GIF_BYTES = 500 * 1024;
export const TARGET_BYTES = 400 * 1024;
export const MAX_STORED_BYTES = 1024 * 1024;
const MAX_SIDE = 2000;
const SHRUNK_MIN_SIDE = 1600;
const SHRINK_RATIO = 0.8;
const QUALITY_STEPS = [0.9, 0.85, 0.8];

export class ImageRefusal extends Error {}

export interface PreparedImage {
  readonly blob: Blob;
  readonly mime: string;
}

export async function prepareImage(source: Blob): Promise<PreparedImage> {
  if (source.size === 0) throw new ImageRefusal("That image is empty.");
  if (source.size > MAX_SOURCE_BYTES) throw new ImageRefusal("Images over 100 MB cannot be inserted.");
  const head = new Uint8Array(await source.slice(0, 4096).arrayBuffer());
  const kind = sniff(head);
  if (kind === "svg") throw new ImageRefusal("SVG images cannot be inserted. Use PNG, JPEG, GIF or WebP.");
  if (kind === undefined) throw new ImageRefusal("Use a PNG, JPEG, GIF or WebP image.");
  if (kind === "gif") {
    if (source.size > MAX_GIF_BYTES) throw new ImageRefusal("GIF images must be 500 KB or smaller.");
    return { blob: source.slice(0, source.size, "image/gif"), mime: "image/gif" };
  }
  const bitmap = await createImageBitmap(source, { imageOrientation: "from-image" });
  try {
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    let longest = Math.max(1, Math.round(Math.max(bitmap.width, bitmap.height) * scale));
    draw(canvas, bitmap, longest);
    for (const quality of QUALITY_STEPS) {
      const blob = await encode(canvas, quality);
      if (blob.size <= TARGET_BYTES) return { blob, mime: "image/webp" };
    }
    if (longest > SHRUNK_MIN_SIDE) {
      longest = Math.max(SHRUNK_MIN_SIDE, Math.floor(longest * SHRINK_RATIO));
      draw(canvas, bitmap, longest);
    }
    const blob = await encode(canvas, QUALITY_STEPS[QUALITY_STEPS.length - 1]!);
    if (blob.size > MAX_STORED_BYTES) throw new ImageRefusal("The image is still larger than 1 MB after resizing.");
    return { blob, mime: "image/webp" };
  } finally {
    bitmap.close();
  }
}

function sniff(head: Uint8Array): "png" | "jpeg" | "gif" | "webp" | "svg" | undefined {
  const text = new TextDecoder().decode(head).replace(/^﻿/, "").trimStart().toLowerCase();
  if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) return "png";
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "jpeg";
  if (text.startsWith("gif87a") || text.startsWith("gif89a")) return "gif";
  if (text.startsWith("riff") && text.slice(8, 12) === "webp") return "webp";
  if (text.startsWith("<svg") || (text.startsWith("<?xml") && text.includes("<svg"))) return "svg";
  return undefined;
}

function draw(canvas: HTMLCanvasElement, bitmap: ImageBitmap, longest: number): void {
  const scale = longest / Math.max(bitmap.width, bitmap.height);
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext("2d");
  if (context === null) throw new ImageRefusal("This window cannot resize images.");
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
}

function encode(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob === null || blob.type !== "image/webp") reject(new ImageRefusal("This window cannot encode WebP images."));
      else resolve(blob);
    }, "image/webp", quality);
  });
}
