import type { ServedPage } from "../protocol/bridge.ts";
import { isLoopbackHost } from "./loopback.ts";

export function isPageServerPath(entry: string): boolean {
    return entry.startsWith("/") && !entry.startsWith("//");
}

export function resolveAddress(text: string, base: string | undefined): string {
    const address = text.trim();
    if (address === "" || isPageServerPath(address) || base === undefined) return address;
    try {
        const pageServer = new URL(base);
        const url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(address) ? address : `http://${address}`);
        if (url.protocol === pageServer.protocol && url.port === pageServer.port && isLoopbackHost(pageServer.hostname) && isLoopbackHost(url.hostname)) {
            return `${url.pathname}${url.search}${url.hash}`;
        }
    } catch {
        return address;
    }
    return address;
}

// The listed page a page server path belongs to: its own path, or a query or hash on it.
export function pageAt(path: string, pages: readonly ServedPage[]): ServedPage | undefined {
    const bare = path.replace(/[?#].*$/, "").replace(/(.)\/+$/, "$1");
    return pages.find((page) => page.path === bare);
}

export function pageAtOrPath(path: string, pages: readonly ServedPage[]): ServedPage {
    return pageAt(path, pages) ?? { label: path, path: path.replace(/[?#].*$/, "") };
}
