import { CatalogPreviewBar } from "../../customize/CatalogPreviewBar.tsx";
import { useDiscoverThemes, type DiscoverThemesState } from "../../customize/useDiscoverThemes.ts";
import type { DesktopBridge } from "../../protocol/bridge.ts";
import type { CatalogTheme } from "../../protocol/extension-catalog.ts";

function desktopBridge(): DesktopBridge | undefined {
    return typeof window === "undefined" ? undefined : window.veraDesktop;
}

function MoreThemeCard({ theme, state }: { readonly theme: CatalogTheme; readonly state: DiscoverThemesState }) {
    const [surface, text, accent] = theme.palette;
    const busy = state.fetching !== undefined || state.preview !== undefined;
    return (
        <button
            type="button"
            className="appearance-theme"
            disabled={busy}
            data-more-theme={theme.id}
            onClick={() => state.start(theme.id)}
        >
            <span className="appearance-preview" style={{ background: surface }}>
                <span className="appearance-preview-line" style={{ background: text }} />
                <span className="appearance-preview-line short" style={{ background: text }} />
                <span className="appearance-preview-dot" style={{ background: accent }} />
            </span>
            <span className="appearance-theme-name">{state.fetching === theme.id ? "Downloading…" : theme.name}</span>
        </button>
    );
}

// Shows nothing while the catalog loads, when it is unavailable, and when every theme in it is installed.
export function MoreThemesView({ state }: { readonly state: DiscoverThemesState }) {
    const { list, preview, failure } = state;
    if (list.phase === "loading" || list.phase === "unavailable") return null;
    if (list.phase === "failed") {
        return (
            <>
                <h2 className="settings-sec">More themes</h2>
                <p className="settings-muted" role="status" data-tone="danger" data-more-failed>{list.reason}</p>
                <button type="button" className="ghost-btn" data-more-retry onClick={state.retry}>Retry</button>
            </>
        );
    }
    const themes = list.themes.filter((theme) => !theme.installed);
    if (themes.length === 0) return null;
    return (
        <>
            <h2 className="settings-sec">More themes</h2>
            <p className="settings-muted">Click one to try it.</p>
            {failure === undefined ? null : <p className="settings-muted" role="status" data-tone="danger">{failure}</p>}
            <div className="appearance-themes">
                {themes.map((theme) => <MoreThemeCard key={theme.id} theme={theme} state={state} />)}
            </div>
            {preview === undefined ? null : <CatalogPreviewBar preview={preview} state={state} />}
        </>
    );
}

function MoreThemesWithBridge({ bridge }: { readonly bridge: DesktopBridge }) {
    return <MoreThemesView state={useDiscoverThemes(bridge)} />;
}

// A page hidden behind another tab stays mounted, so leaving it has to drop the hook and with it any preview.
export function MoreThemes({ visible = true }: { readonly visible?: boolean }) {
    const bridge = desktopBridge();
    return bridge === undefined || !visible ? null : <MoreThemesWithBridge bridge={bridge} />;
}
