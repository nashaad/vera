import { endpointRequest } from "../providers/endpoint-url.ts";
export { responseContainsUrlSecrets as feedResponseContainsUrlSecrets } from "../providers/endpoint-url.ts";

export function feedRequest(url: string, signal?: AbortSignal): { url: string; init: RequestInit } {
    return endpointRequest(url, { ...(signal === undefined ? {} : { signal }) });
}
