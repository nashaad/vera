import { isSecureCredentialUrl } from "../net/loopback.ts";
import type { StoredToken, TokenStore } from "../../extensions/mcp/tokens.ts";

const REVOKE_TIMEOUT_MS = 3_000;

/**
 * Asks the server to revoke the stored access token. False when there is no
 * usable revoke URL, or the server refuses, cannot be reached or does not
 * answer in time.
 */
export async function revokeStoredToken(
    token: Pick<StoredToken, "accessToken" | "revokeUrl">,
    send: typeof fetch = fetch,
    timeoutMs: number = REVOKE_TIMEOUT_MS,
): Promise<boolean> {
    if (token.revokeUrl === undefined || !isSecureCredentialUrl(token.revokeUrl)) {
        return false;
    }
    try {
        const response = await send(token.revokeUrl, {
            method: "POST",
            headers: { authorization: `Bearer ${token.accessToken}` },
            redirect: "error",
            signal: AbortSignal.timeout(timeoutMs),
        });
        return response.ok && !(await refusedInBody(response));
    } catch {
        return false;
    }
}

// Some providers report a refused revoke as HTTP 200 with `ok: false`.
async function refusedInBody(response: Response): Promise<boolean> {
    const body = await response.json().catch(() => undefined) as
        | { ok?: unknown }
        | undefined;
    return body?.ok === false;
}

/**
 * Deletes a server's saved sign-in, then revokes it. Undefined when there was
 * none.
 */
export async function signOutServer(
    store: TokenStore,
    serverName: string,
): Promise<{ readonly revoked: boolean } | undefined> {
    const token = store.remove(serverName);
    if (token === undefined) return undefined;
    return { revoked: await revokeStoredToken(token) };
}
