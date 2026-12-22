import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import type { BunPlugin } from "bun";

const ROOT = import.meta.dir;
const EXCALIDRAW_DIST = join(ROOT, "node_modules/@excalidraw/excalidraw/dist/prod");
const FONT_DIR = join(EXCALIDRAW_DIST, "fonts");
const ENTRY = join(ROOT, "browser/main.tsx");
export const BUNDLE_PATH = join(ROOT, "dist/board.js");

// The 12 MB Xiaolai family is left out; its addresses stay relative and fail locally.
const SKIPPED_FONT_FAMILIES = new Set(["Xiaolai"]);
const FONT_ADDRESS = /\.\/fonts\/([A-Za-z]+)\/([A-Za-z0-9._-]+\.woff2)/g;
const REMOTE_FALLBACK = "https://esm.sh/";
const DEFAULT_ASSET_BASE = "http://127.0.0.1:4870/missing-asset/";

const fontCache = new Map<string, string>();
let currentAssetBase = DEFAULT_ASSET_BASE;

function fontDataUrl(family: string, file: string): string {
  const key = `${family}/${file}`;
  const cached = fontCache.get(key);
  if (cached) {
    return cached;
  }
  const bytes = readFileSync(join(FONT_DIR, family, file));
  const dataUrl = `data:font/woff2;base64,${bytes.toString("base64")}`;
  fontCache.set(key, dataUrl);
  return dataUrl;
}

export function inlineFonts(text: string, assetBase: string): string {
  return text
    .replaceAll(REMOTE_FALLBACK, assetBase)
    .replace(FONT_ADDRESS, (match, family: string, file: string) =>
      SKIPPED_FONT_FAMILIES.has(family) ? match : fontDataUrl(family, file),
    );
}

const excalidrawAssetsPlugin: BunPlugin = {
  name: "excalidraw-assets",
  setup(builder) {
    builder.onLoad({ filter: /dist[\\/]prod[\\/].*\.(js|css)$/ }, async ({ path }) => {
      const text = inlineFonts(await Bun.file(path).text(), currentAssetBase);
      return { contents: text, loader: path.endsWith(".css") ? "text" : "js" };
    });
  },
};

export async function buildBundle(assetBase = DEFAULT_ASSET_BASE): Promise<{ bytes: number; path: string }> {
  currentAssetBase = assetBase;
  await mkdir(join(ROOT, "dist"), { recursive: true });
  const result = await Bun.build({
    entrypoints: [ENTRY],
    outdir: join(ROOT, "dist"),
    naming: "board.js",
    target: "browser",
    format: "esm",
    minify: true,
    conditions: ["production"],
    splitting: false,
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [excalidrawAssetsPlugin],
  });
  if (!result.success) {
    const messages = result.logs.map((log) => log.message).join("\n");
    throw new Error(`bundle failed:\n${messages}`);
  }
  const size = Bun.file(BUNDLE_PATH).size;
  return { bytes: size, path: BUNDLE_PATH };
}

if (import.meta.main) {
  const { bytes, path } = await buildBundle();
  console.log(`${path} ${(bytes / 1024 / 1024).toFixed(2)} MiB`);
}
