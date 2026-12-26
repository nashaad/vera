import { ChevronRightIcon } from "../components/Icons.tsx";
import { requestNewChatPrefill } from "../composer/newChatPrefill.ts";
import { catalogListing, type PluginListing } from "../plugins/catalog.ts";
import { PluginDetailHead } from "../plugins/PluginDetailHead.tsx";
import { PluginContents, PluginInformation, PluginPrompts } from "../plugins/PluginDetailSections.tsx";
import { PluginInstallDialogs } from "../plugins/PluginInstallDialogs.tsx";
import { PluginSignInPanel } from "../plugins/PluginSignInPanel.tsx";
import { PluginStatus } from "../plugins/PluginStatus.tsx";
import { RemovePluginSheet } from "../plugins/RemovePluginSheet.tsx";
import { usePluginDetail } from "../plugins/usePluginDetail.ts";
import type { DesktopBridge } from "../protocol/bridge.ts";
import { useRouter } from "./router.tsx";

function desktopBridge(): DesktopBridge | undefined {
    return typeof window === "undefined" ? undefined : window.veraDesktop;
}

export function PluginDetailPage({ id, visible = true }: { readonly id: string; readonly visible?: boolean }) {
    const listing = catalogListing(id);
    if (listing === undefined) return <PluginNotFound />;
    return <ListedPlugin key={listing.id} listing={listing} visible={visible} />;
}

function PluginNotFound() {
    const { navigate } = useRouter();
    return (
        <div className="page-scroll"><div className="page"><div className="page-inner catalog-page" data-wide="true">
            <h1 className="catalog-title">Plugin not found</h1>
            <p className="catalog-lede">This build does not carry that plugin.</p>
            <button type="button" className="catalog-add" onClick={() => navigate({ kind: "customize" })}>Back to Plugins</button>
        </div></div></div>
    );
}

function ListedPlugin({ listing, visible }: { readonly listing: PluginListing; readonly visible: boolean }) {
    const { navigate } = useRouter();
    const bridge = desktopBridge();
    const plugin = usePluginDetail(bridge, listing, visible);
    const { state, record, report, install, signIn } = plugin;

    function startPrompt(text: string): void {
        requestNewChatPrefill(text);
        navigate({ kind: "home" });
    }

    return (
        <div className="page-scroll">
            <div className="page plugins-frame">
                <div className="page-inner catalog-page plugin-detail-page" data-wide="true">
                    <button type="button" className="plugin-breadcrumb" onClick={() => navigate({ kind: "customize" })} data-plugin-breadcrumb>
                        Plugins <ChevronRightIcon /> <span>{listing.name}</span>
                    </button>
                    <PluginDetailHead
                        listing={listing}
                        state={state}
                        busy={install.busy}
                        onInstall={() => install.open(listing)}
                        onToggle={plugin.toggle}
                        onRemove={plugin.askRemove}
                        onOpenFolder={plugin.openFolder}
                    />
                    <PluginStatus listing={listing} state={state} onRetry={plugin.retry} />
                    {report === undefined ? null : (
                        <p className="catalog-note" role="status" data-tone={report.ok ? undefined : "danger"}>{report.message}</p>
                    )}
                    <PluginPrompts listing={listing} onStart={startPrompt} />
                    <p className="plugin-detail-description">{listing.description}</p>
                    {record !== undefined && signIn.needed ? (
                        <PluginSignInPanel name={listing.name} enabled={record.enabled} signIn={signIn} />
                    ) : null}
                    <PluginContents listing={listing} />
                    <PluginInformation
                        listing={listing}
                        version={record?.version ?? listing.version}
                        onOpenLink={(url) => { void bridge?.openExternalUrl(url); }}
                    />
                </div>
            </div>
            <PluginInstallDialogs install={install} />
            {plugin.removing ? (
                <RemovePluginSheet name={listing.name} onCancel={plugin.cancelRemove} onConfirm={plugin.confirmRemove} />
            ) : null}
        </div>
    );
}
