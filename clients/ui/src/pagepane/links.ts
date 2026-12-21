import { isPageServerPath, pageAtOrPath, resolveAddress } from "../browser/address.ts";
import type { ServedPage, ServedPagesAnswer } from "../protocol/bridge.ts";

export interface PageServerLink {
    readonly page: ServedPage;
    // The page server path the link names, with its query.
    readonly path: string;
}

// Full loopback addresses with a port, the only bare text that can name the page server.
export const PAGE_SERVER_ADDRESS = String.raw`https?:\/\/(?:127\.0\.0\.1|localhost|vera\.localhost|\[::1\]):\d+\/[^\s<>"'\x60)\]]*`;
const TRAILING_PUNCTUATION = /[.,;:!?]+$/;

// Only full addresses on this host's page server are page links.
export function pageServerLink(address: string, pageServer: ServedPagesAnswer | undefined): PageServerLink | undefined {
    if (pageServer === undefined || !/^https?:\/\//.test(address)) return undefined;
    const path = resolveAddress(address, pageServer.url);
    if (!isPageServerPath(path)) return undefined;
    return { page: pageAtOrPath(path, pageServer.pages), path };
}

export type TextPart =
    | { readonly kind: "text"; readonly text: string }
    | { readonly kind: "url"; readonly url: string };

// Splits text around the loopback addresses in it, leaving punctuation that ends a sentence outside the address.
export function splitAddresses(text: string): readonly TextPart[] {
    const parts: TextPart[] = [];
    let last = 0;
    for (const match of text.matchAll(new RegExp(PAGE_SERVER_ADDRESS, "g"))) {
        const at = match.index ?? 0;
        const url = match[0].replace(TRAILING_PUNCTUATION, "");
        if (at > last) parts.push({ kind: "text", text: text.slice(last, at) });
        parts.push({ kind: "url", url });
        last = at + url.length;
    }
    if (last < text.length) parts.push({ kind: "text", text: text.slice(last) });
    return parts;
}
