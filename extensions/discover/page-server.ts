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
        const [client, style] = await Promise.all([
            Bun.file(new URL("./client.js", import.meta.url)).text(),
            Bun.file(new URL("./page.css", import.meta.url)).text(),
        ]);
        const csp = `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'`;
        const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="viewport" content="width=device-width,initial-scale=1"><style nonce="${nonce}">${style}</style></head><body><main id="root"></main><script nonce="${nonce}">window.discoverFeed=${data};\n${client}</script></body></html>`;
        return new Response(html, { headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
            "content-security-policy": csp,
            "x-content-type-options": "nosniff",
        } });
    });
}
