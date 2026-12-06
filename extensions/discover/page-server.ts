import type { VeraAnnexPageApi } from "../../src/sdk/annex-pages.ts";
import config from "./config.json";
import fixture from "./fixture.json";
import { parseFeed } from "./feed.ts";

const MAX_FEED_BYTES = 1024 * 1024;

export async function loadFeed(feedUrl: string | null, fetcher: (url: URL, options: RequestInit) => Promise<Response> = fetch): Promise<unknown> {
    if (feedUrl === null) return fixture;
    try {
        const url = new URL(feedUrl);
        if (url.protocol !== "https:") return fixture;
        const response = await fetcher(url, { signal: AbortSignal.timeout(5000), redirect: "error" });
        if (!response.ok || Number(response.headers.get("content-length")) > MAX_FEED_BYTES || response.body === null) return fixture;
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > MAX_FEED_BYTES) { await reader.cancel(); return fixture; }
            chunks.push(value);
        }
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
        const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
        const posts = parseFeed(parsed);
        return posts === undefined ? fixture : { posts };
    } catch {
        return fixture;
    }
}

export function activatePage(page: VeraAnnexPageApi): void {
    page.route("view", async () => {
        const nonce = crypto.randomUUID();
        const data = JSON.stringify(await loadFeed(config.feedUrl)).replaceAll("<", "\\u003c");
        const client = await Bun.file(new URL("./client.js", import.meta.url)).text();
        const csp = `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'`;
        const html = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="viewport" content="width=device-width,initial-scale=1"><style nonce="${nonce}">html{color-scheme:light dark}body{font:14px system-ui;color:CanvasText;background:Canvas;margin:20px}button{font:inherit;color:inherit;background:ButtonFace;border:1px solid GrayText;border-radius:5px;padding:8px;cursor:pointer}article{border-top:1px solid GrayText;margin-top:16px}.picks{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}.picks button{white-space:pre-line;text-align:left}label{margin-left:12px}svg{width:100%;max-height:240px;border-left:1px solid GrayText;border-bottom:1px solid GrayText;margin-top:12px}.frontier{fill:none;stroke:LinkText;stroke-width:2}circle{fill:LinkText;stroke:LinkText;stroke-width:2;cursor:pointer}circle.hollow{fill:Canvas}.detail{padding:12px;border:1px solid GrayText;border-radius:8px}nav button{display:block;margin:4px 0}</style></head><body><main id="root"></main><script nonce="${nonce}">window.discoverFeed=${data};\n${client}</script></body></html>`;
        return new Response(html, { headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
            "content-security-policy": csp,
            "x-content-type-options": "nosniff",
        } });
    });
}
