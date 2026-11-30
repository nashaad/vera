export function loopback(url) {
    try {
        const parsed = new URL(url);
        if (!["http:", "https:", "ws:", "wss:"].includes(parsed.protocol)) return true;
        const hostname = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
        return hostname === "localhost" || hostname === "::1" || /^127(?:\.\d{1,3}){3}$/.test(hostname);
    } catch { return false; }
}
