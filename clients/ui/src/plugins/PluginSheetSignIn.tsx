import { useMemo, useState } from "react";

import type { DesktopBridge } from "../protocol/bridge.ts";
import { useInstallStates } from "./installState.ts";
import { itemName } from "./itemNames.ts";
import { PluginSignInPanel } from "./PluginSignInPanel.tsx";
import type { PluginReport, ShowReport } from "./report.ts";
import { usePluginSignIn } from "./usePluginSignIn.ts";

interface SheetSignInProps {
    readonly bridge: DesktopBridge;
    readonly beginReport: (keep?: boolean) => ShowReport;
    readonly changed: () => void;
}

// One sign-in panel for each OAuth server of an installed plugin.
export function PluginSheetSignIn({ plugin, bridge, beginReport, changed }: SheetSignInProps & { readonly plugin: string }) {
    const ids = useMemo(() => [plugin], [plugin]);
    const states = useInstallStates(bridge, ids);
    // The sheet covers the page's status line, so it repeats what its own sign-ins report.
    const [report, setReport] = useState<PluginReport | undefined>(undefined);
    const state = states.stateOf(plugin);
    if (state.phase !== "installed" && state.phase !== "other") return null;

    function begin(keep?: boolean): ShowReport {
        const show = beginReport(keep);
        setReport(undefined);
        return (next) => {
            show(next);
            setReport(next);
        };
    }

    return (
        <>
            {state.record.sign_in_servers.map((server) => (
                <ServerSignIn
                    key={server}
                    server={server}
                    enabled={state.record.enabled}
                    revision={states.revision}
                    bridge={bridge}
                    beginReport={begin}
                    changed={changed}
                />
            ))}
            {report === undefined ? null : (
                <p className="catalog-note" role="status" data-tone={report.ok ? undefined : "danger"}>{report.message}</p>
            )}
        </>
    );
}

function ServerSignIn({ server, enabled, revision, bridge, beginReport, changed }: SheetSignInProps & {
    readonly server: string;
    readonly enabled: boolean;
    readonly revision: number;
}) {
    const name = itemName(server);
    const signIn = usePluginSignIn(bridge, { server, name, needed: true }, revision, beginReport, changed);
    return <PluginSignInPanel name={name} enabled={enabled} signIn={signIn} />;
}
