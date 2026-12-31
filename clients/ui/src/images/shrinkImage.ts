import { imageBlob } from "./imageBytes.ts";

// Twice the largest size a thumbnail is drawn at, for dense screens.
const HEIGHT = 128;
const MAX_WIDTH = 240;

// A small copy of an image as a data URL, or nothing when it cannot be decoded.
// The image is decoded from its bytes: a large data URL given to an <img> stays
// in memory after the thumbnail is made.
export async function shrinkImage(source: string | Blob): Promise<string | undefined> {
    try {
        const bitmap = await createImageBitmap(imageBlob(source));
        try {
            return drawSmall(bitmap);
        } finally {
            bitmap.close();
        }
    } catch {
        return undefined;
    }
}

function drawSmall(image: ImageBitmap): string | undefined {
    const { width, height } = image;
    const scale = Math.min(1, HEIGHT / height);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.min(MAX_WIDTH, Math.round(width * scale)));
    canvas.height = Math.max(1, Math.round(height * scale));
    // A very wide image is cut to its middle.
    const sourceWidth = canvas.width / scale;
    const context = canvas.getContext("2d");
    if (context === null) return undefined;
    context.drawImage(image, (width - sourceWidth) / 2, 0, sourceWidth, height, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/webp");
}
