import type { ContentAreaId } from "../layout/model.ts";
import { openPageServerPath, type PageHost } from "../pagepane/open.ts";
import type { ServedPagesAnswer } from "../protocol/bridge.ts";
import { isPageServerPath, pageAtOrPath, resolveAddress } from "./address.ts";
import { isLoopbackHost } from "./loopback.ts";
import { browserUrl } from "./url.ts";

const MAX_PAGE_SERVER_PATH = 2_000;

export function openPageServerAddress(host: PageHost, pageServer: ServedPagesAnswer | undefined, value: string, area?: ContentAreaId): boolean {
    const path = resolveAddress(value, pageServer?.url);
    if (!isPageServerPath(path)) {
        if (pageServer !== undefined) return false;
        const url = browserUrl(value);
        return url !== undefined && isLoopbackHost(new URL(url).hostname);
    }
    if (pageServer === undefined || path.length > MAX_PAGE_SERVER_PATH) return true;
    openPageServerPath(host, pageAtOrPath(path, pageServer.pages), path, area);
    return true;
}
