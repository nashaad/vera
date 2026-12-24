import type { PluginInstallPreview as Preview, PluginInstallPreviewMcpServer } from "../protocol/plugin-install.ts";
import { OverlaySheet } from "../overlays/OverlaySheet.tsx";
import type { PluginListing } from "./catalog.ts";
import { itemName } from "./itemNames.ts";

interface PluginInstallPreviewProps {
    readonly preview: Preview;
    // The catalog listing being installed; absent for a folder the person chose.
    readonly listing?: PluginListing;
    /** The plugin signs in after install, so the restart note becomes a sign-in note. */
    readonly signIn?: boolean;
    readonly busy: boolean;
    readonly onCancel: () => void;
    readonly onInstall: () => void;
}

export function pluginRestartNotes(
    preview: Preview,
    options: { readonly signIn?: boolean } = {},
): readonly string[] {
    const notes: string[] = [];
    if (preview.needs_host_restart) {
        notes.push(options.signIn === true
            ? "Sign in after installing to finish setup; Vera reconnects once."
            : "Vera reconnects when its running turns end.");
    }
    if (preview.needs_desktop_restart) {
        notes.push("Reload desktop extensions or restart the app to load its desktop extension.");
    }
    return notes;
}

function names(values: readonly string[]): string {
    return values.length === 0 ? "None" : values.join(", ");
}

// Where a server connects, and for a sign-in server who is asked and for what.
function McpServer({ server }: { readonly server: PluginInstallPreviewMcpServer }) {
    const signIn = server.sign_in;
    return (
        <div className="plugin-server">
            <span>{itemName(server.name)} ({server.transport}{server.auth === "oauth" ? ", needs sign-in" : ""})</span>
            {server.url === undefined ? null : <span className="plugin-code">{server.url}</span>}
            {signIn === undefined || signIn.hosts.length === 0 ? null : <span>Signs in at {signIn.hosts.join(", ")}</span>}
            {signIn === undefined ? null : <span>Scopes: {signIn.scopes.length === 0 ? "none listed" : signIn.scopes.join(", ")}</span>}
        </div>
    );
}

export function PluginInstallRefusal({ reason, onClose }: { readonly reason: string; readonly onClose: () => void }) {
    return (
        <OverlaySheet
            name="plugin-install-refused"
            title="Install plugin"
            className="plugins-sheet"
            onClose={onClose}
            foot={<button className="ghost-btn" type="button" onClick={onClose}>Close</button>}
        >
            <p className="plugin-sheet-description" role="alert">{reason}</p>
        </OverlaySheet>
    );
}

export function PluginInstallPreview({ preview, listing, signIn, busy, onCancel, onInstall }: PluginInstallPreviewProps) {
    const restartNotes = pluginRestartNotes(preview, { signIn: signIn === true });
    return (
        <OverlaySheet
            name="plugin-install"
            prompt
            title={`Install ${itemName(listing?.name ?? preview.name)}`}
            className="plugins-sheet"
            onClose={busy ? () => undefined : onCancel}
            foot={<>
                <button className="ghost-btn" type="button" disabled={busy} onClick={onCancel}>Cancel</button>
                <button className="plugin-try" type="button" disabled={busy} onClick={onInstall}>{busy ? "Installing..." : "Install"}</button>
            </>}
        >
            <p className="plugin-sheet-description">{preview.description ?? "Review this plugin before installing it."}</p>
            <div className="plugin-install-details">
                <dl className="plugin-facts">
                    {/* A catalog package's folder is a path inside the app. */}
                    {listing === undefined ? <><dt>Folder</dt><dd className="plugin-code">{preview.source_path}</dd></> : null}
                    <dt>Version</dt><dd>{preview.version ?? "-"}</dd>
                    <dt>Skills</dt><dd>{names(preview.skills)}</dd>
                    <dt>Agents</dt><dd>{names(preview.agents)}</dd>
                    <dt>MCP servers</dt>
                    <dd>{preview.mcp.servers.length === 0 ? "None" : preview.mcp.servers.map((server) => <McpServer key={server.name} server={server} />)}</dd>
                    <dt>MCP status</dt><dd>{preview.mcp_enabled ? "Enabled" : "Disabled"}</dd>
                    <dt>Host extension</dt><dd>{preview.host_extension_id ?? "None"}</dd>
                    <dt>Desktop extension</dt><dd>{preview.desktop_extension_id ?? "None"}</dd>
                </dl>
                {preview.replaces === null ? null : (
                    <p className="plugin-note">Replaces {itemName(preview.replaces.name)} from <code>{preview.replaces.source_path}</code>.</p>
                )}
                {preview.mcp.skipped.map((server) => (
                    <p className="plugin-note" key={server.name}>Skipped {itemName(server.name)}: {server.reason}</p>
                ))}
                {preview.mcp.notes.map((note, index) => <p className="plugin-note" key={`mcp:${index}`}>{note}</p>)}
                {preview.ignored.map((note, index) => <p className="plugin-note" key={`ignored:${index}`}>{note}</p>)}
                {preview.warnings.map((warning, index) => <p className="plugin-note" key={`warning:${index}`}>Warning: {warning}</p>)}
                {restartNotes.map((note) => <p className="plugin-note" key={note}>{note}</p>)}
            </div>
        </OverlaySheet>
    );
}
