import type { DesktopExtensionsState } from "../customize/useDesktopExtensions.ts";
import { itemName } from "./itemNames.ts";

export function ExtensionPreview({ extensions }: { readonly extensions: DesktopExtensionsState }) {
    const preview = extensions.preview;
    if (preview === undefined) return null;
    return (
        <div className="plugin-extension-preview" data-desktop-extension-preview={preview.token}>
            <div>
                <strong title={preview.id}>{itemName(preview.id)}</strong> {preview.version}
            </div>
            <p className="plugin-empty">
                {preview.themes.length === 0 ? "No themes" : `Themes: ${preview.themes.join(", ")}`}
            </p>
            {preview.replaces === undefined ? null : <p className="plugin-empty">Replaces version {preview.replaces}.</p>}
            {preview.hasUnavailableContributions ? (
                <p className="plugin-empty">Some task, page, or menu contributions are not loaded by this version of Vera.</p>
            ) : null}
            <div className="plugin-extension-actions">
                <button type="button" className="ghost-btn" data-desktop-extension-cancel onClick={extensions.cancel}>Cancel</button>
                <button type="button" className="solid-btn" data-desktop-extension-confirm disabled={extensions.busy} onClick={extensions.confirm}>Install</button>
            </div>
        </div>
    );
}
