import { PluginInstallPreview, PluginInstallRefusal } from "./PluginInstallPreview.tsx";
import type { PluginInstall } from "./usePluginInstall.ts";

export function PluginInstallDialogs({ install }: { readonly install: PluginInstall }) {
    const { sheet, refusal } = install;
    return (
        <>
            {refusal === undefined ? null : <PluginInstallRefusal reason={refusal} onClose={install.dismissRefusal} />}
            {sheet === undefined ? null : (
                <PluginInstallPreview
                    preview={sheet.preview}
                    listing={sheet.listing}
                    signIn={sheet.signIn}
                    busy={install.busy}
                    onCancel={install.cancel}
                    onInstall={install.confirm}
                />
            )}
        </>
    );
}
