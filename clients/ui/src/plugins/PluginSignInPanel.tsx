import type { McpLoginState } from "../protocol/bridge.ts";
import type { PluginSignIn } from "./usePluginSignIn.ts";

function loginStatusText(name: string, login: McpLoginState | undefined): string {
    if (login === undefined) return `Checking ${name}...`;
    if (!login.signedIn) {
        return login.status === "expired"
            ? `${name} sign-in expired. Sign in again.`
            : `${name} is not signed in.`;
    }
    switch (login.status) {
        case "renewing":
            return `${name} sign-in has expired. Vera renews it the next time it uses ${name}.`;
        case "expired":
            return `${name} rejected the saved sign-in. Sign in again.`;
        case "unreachable":
            return `${name} is signed in, but ${name} could not be reached.`;
        default:
            return `${name} is connected.`;
    }
}

export function PluginSignInPanel({ name, enabled, signIn }: {
    readonly name: string;
    readonly enabled: boolean;
    readonly signIn: PluginSignIn;
}) {
    const { login, signingIn, signingOut } = signIn;
    const canSignIn = enabled && (login === undefined || !login.signedIn || login.status === "expired");
    return (
        <div className="plugin-login" data-signed-in={login?.signedIn === true}>
            <span>{enabled ? loginStatusText(name, login) : `${name} is turned off.`}</span>
            {canSignIn ? (
                <button type="button" className="catalog-add" data-plugin-sign-in disabled={signingIn} onClick={signIn.signIn}>
                    {signingIn ? `Waiting for ${name}...` : `Sign in to ${name}`}
                </button>
            ) : null}
            {signingIn ? (
                <button type="button" className="ghost-btn" data-plugin-sign-in-cancel onClick={signIn.cancel}>Cancel</button>
            ) : null}
            {login?.signedIn === true ? (
                <button type="button" className="catalog-add" data-plugin-sign-out disabled={signingOut} onClick={signIn.signOut}>
                    {signingOut ? "Signing out..." : "Sign out"}
                </button>
            ) : null}
        </div>
    );
}
