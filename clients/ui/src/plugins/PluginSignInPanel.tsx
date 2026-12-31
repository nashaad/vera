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

function saysConnected(login: McpLoginState | undefined): boolean {
    return login?.signedIn === true
        && login.status !== "renewing" && login.status !== "expired" && login.status !== "unreachable";
}

// While the browser sign-in is open, the only thing to do here is cancel it.
function WaitingPanel({ name, signIn }: { readonly name: string; readonly signIn: PluginSignIn }) {
    return (
        <div className="plugin-login" data-signed-in={signIn.login?.signedIn === true}>
            <span>{`Finish signing in to ${name} in your browser.`}</span>
            <button type="button" className="ghost-btn" data-plugin-sign-in-cancel onClick={signIn.cancel}>Cancel</button>
        </div>
    );
}

export function PluginSignInPanel({ name, enabled, signIn }: {
    readonly name: string;
    readonly enabled: boolean;
    readonly signIn: PluginSignIn;
}) {
    const { login, signingIn, signingOut } = signIn;
    if (signingIn) return <WaitingPanel name={name} signIn={signIn} />;
    const canSignIn = enabled && (login === undefined || !login.signedIn || login.status === "expired");
    return (
        <div className="plugin-login" data-signed-in={login?.signedIn === true} data-connected={enabled && saysConnected(login)}>
            <span>{enabled ? loginStatusText(name, login) : `${name} is turned off.`}</span>
            {canSignIn ? (
                <button type="button" className="catalog-add" data-plugin-sign-in onClick={signIn.signIn}>{`Sign in to ${name}`}</button>
            ) : null}
            {login?.signedIn === true ? (
                <button type="button" className="ghost-btn" data-plugin-sign-out disabled={signingOut} onClick={signIn.signOut}>
                    {signingOut ? "Signing out..." : "Sign out"}
                </button>
            ) : null}
        </div>
    );
}
