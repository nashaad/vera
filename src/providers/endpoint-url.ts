export function responseContainsUrlSecrets(value: unknown, url: string): boolean {
    const parsed = new URL(url);
    const parts = [
        url, parsed.toString(), parsed.hostname, parsed.host, parsed.username, parsed.password,
        ...parsed.searchParams.values(),
        ...parsed.pathname.split("/").filter((segment) => segment.length >= 8),
    ];
    if (parsed.username || parsed.password) {
        const username = decodeURIComponent(parsed.username);
        const password = decodeURIComponent(parsed.password);
        parts.push(Buffer.from(`${username}:${password}`).toString("base64"));
    }
    const secrets = new Set<string>();
    for (const part of parts) {
        if (!part) continue;
        secrets.add(part);
        try { secrets.add(decodeURIComponent(part)); } catch {}
    }
    const needles = [...secrets];
    let remaining = 100_000;
    const containsSecret = (entry: unknown, depth: number): boolean => {
        remaining -= 1;
        if (remaining < 0 || depth > 64) return true;
        if (typeof entry === "string") {
            return needles.some((secret) =>
                entry === secret || (secret.length >= 8 && entry.includes(secret))
            );
        }
        if (Array.isArray(entry)) {
            for (const item of entry) if (containsSecret(item, depth + 1)) return true;
        } else if (entry !== null && typeof entry === "object") {
            for (const key in entry) {
                if (Object.hasOwn(entry, key) && containsSecret((entry as Record<string, unknown>)[key], depth + 1)) return true;
            }
        }
        return false;
    };
    return containsSecret(value, 0);
}

export function endpointRequest(url: string, init: RequestInit = {}): { url: string; init: RequestInit } {
    const parsed = new URL(url);
    if (!parsed.username && !parsed.password) return { url, init };
    const headers = new Headers(init.headers);
    if (headers.has("authorization")) {
        throw new Error("URL credentials cannot be combined with an Authorization header");
    }
    const username = decodeURIComponent(parsed.username);
    const password = decodeURIComponent(parsed.password);
    headers.set("authorization", `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`);
    parsed.username = "";
    parsed.password = "";
    return { url: parsed.toString(), init: { ...init, headers } };
}

export function normalizeOllamaHost(value: string, preserveUrlCredentials = false): string {
    const withScheme = /^https?:\/\//.test(value) ? value : `http://${value}`;
    try {
        const url = new URL(withScheme);
        if (!preserveUrlCredentials) {
            url.search = "";
            url.username = "";
            url.password = "";
        }
        url.hash = "";
        url.pathname = url.pathname.replace(/\/v1\/*$/, "").replace(/\/+$/, "");
        return preserveUrlCredentials ? url.toString() : url.toString().replace(/\/+$/, "");
    } catch {
        return withScheme.replace(/\/+$/, "");
    }
}

export function providerEndpointUrl(baseUrl: string, path: string): string {
    const suffix = path.startsWith("/") ? path : `/${path}`;
    try {
        const url = new URL(baseUrl);
        url.pathname = `${url.pathname.replace(/\/+$/, "")}${suffix}`;
        return url.toString();
    } catch {
        return `${baseUrl.replace(/\/+$/, "")}${suffix}`;
    }
}

// A URL the user wrote for their own provider: any http or https host. Config load and provider
// resolution must both use this, or a saved provider can load and then fail to resolve.
export function isUserProviderUrl(value: string): boolean {
    try {
        const protocol = new URL(value).protocol;
        return protocol === "https:" || protocol === "http:";
    } catch {
        return false;
    }
}
