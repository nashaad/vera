import { isIP } from "node:net";

/** Removes the IPv6 brackets a URL hostname keeps, if present. */
export function bareHostname(hostname: string): string {
    return hostname.length >= 2
        && hostname.startsWith("[")
        && hostname.endsWith("]")
        ? hostname.slice(1, -1)
        : hostname;
}

/** A numeric loopback address: 127.0.0.0/8 or ::1. No names, no DNS. */
export function isNumericLoopbackHostname(hostname: string): boolean {
    const host = bareHostname(hostname);
    return host === "::1" || (isIP(host) === 4 && host.startsWith("127."));
}

/**
 * A loopback host for a URL. `localhost` counts for configuration, but
 * anything else must be a numeric loopback address; a name such as
 * `127.evil.com` is not loopback.
 */
export function isLoopbackHostname(hostname: string): boolean {
    const host = bareHostname(hostname).toLowerCase();
    return host === "localhost" || isNumericLoopbackHostname(host);
}

/** HTTPS, or plain HTTP to this machine: the only URLs a credential is sent to. */
export function isSecureCredentialUrl(value: string): boolean {
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return false;
    }
    return url.protocol === "https:"
        || (url.protocol === "http:" && isLoopbackHostname(url.hostname));
}
