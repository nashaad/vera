import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const packageRoot = process.argv[2];
if (packageRoot === undefined) {
    throw new Error("usage: release-npm-native-smoke.ts <installed-package-directory>");
}

const root = resolve(packageRoot);
const inspectorUrl = pathToFileURL(join(root, "src", "attachments", "sharp-image-inspector.ts")).href;
const { inspectImageWithSharp } = await import(inspectorUrl);
const image = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEklEQVQImWP4z8AAQVDqPwMDAEHSBfsYFwTiAAAAAElFTkSuQmCC",
    "base64",
);
const metadata = await inspectImageWithSharp(image, { maxBytes: 1_024, maxWidth: 10, maxHeight: 10 });
if (metadata.width !== 3 || metadata.height !== 2 || metadata.mediaType !== "image/png") {
    throw new Error("installed Sharp native smoke returned invalid image data");
}

const openTuiUrl = pathToFileURL(
    join(root, "node_modules", "@opentui", "core", "testing.bun.js"),
).href;
const { createTestRenderer } = await import(openTuiUrl);
const setup = await createTestRenderer({ width: 20, height: 4 });
setup.renderer.destroy();

console.log(JSON.stringify({
    bun: Bun.version,
    sharp: true,
    openTui: true,
    width: metadata.width,
    height: metadata.height,
    bytes: image.byteLength,
}));
