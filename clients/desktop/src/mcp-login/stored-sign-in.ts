import type { StoredToken } from "../../../../extensions/mcp/tokens.ts";

export type StoredSignIn =
    | { readonly signedIn: false; readonly expired: boolean }
    | { readonly signedIn: true; readonly renewing: boolean; readonly serverUrl: string; readonly accessToken: string };

// Judges a stored token without touching the network. An expired token with a refresh token
// counts as signed in, because the next use renews it.
export function storedSignIn(token: StoredToken | undefined, now: number): StoredSignIn {
    if (token === undefined || token.accessToken.length === 0 || token.serverUrl === undefined) {
        return { signedIn: false, expired: false };
    }
    const signedIn = { signedIn: true as const, serverUrl: token.serverUrl, accessToken: token.accessToken };
    if (token.expiresAt === undefined || token.expiresAt > now) return { ...signedIn, renewing: false };
    if (token.refreshToken === undefined) return { signedIn: false, expired: true };
    return { ...signedIn, renewing: true };
}
