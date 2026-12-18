import type { StoredToken } from "../../../../extensions/mcp/tokens.ts";

/**
 * Asks the server to revoke the stored access token. Best effort: a server
 * that offers no revoke URL, answers badly, or cannot be reached leaves the
 * local delete as the only effect.
 */
export async function revokeStoredToken(
    token: Pick<StoredToken, "accessToken" | "revokeUrl">,
    send: typeof fetch = fetch,
): Promise<boolean> {
    if (token.revokeUrl === undefined) return false;
    try {
        const response = await send(token.revokeUrl, {
            method: "POST",
            headers: { authorization: `Bearer ${token.accessToken}` },
        });
        return response.ok;
    } catch {
        return false;
    }
}
