import { useState } from "react";
import { setDiscoverSharing } from "../../state/discoverSharing.ts";
import { useDesktopFlags } from "../../state/useDesktopFlags.ts";
import { SettingRow } from "./SettingRow.tsx";

export function PrivacySection() {
    const flags = useDesktopFlags();
    const [error, setError] = useState(false);
    return <>
        <h1>Privacy</h1>
        <SettingRow id="privacy.discover-share" name="Discover model list" description={flags.discoverShare === "on" ? "Discover can see model names and their providers." : "Your model list is not shared with Discover."}>
            {flags.discoverShare === "on" ? <button type="button" className="button" onClick={() => { void setDiscoverSharing(false).then((saved) => setError(!saved)); }}>Stop sharing</button> : null}
        </SettingRow>
        {error ? <p role="alert">Could not save this change. Sharing may resume after restart. <button type="button" onClick={() => { void setDiscoverSharing(false).then((saved) => setError(!saved)); }}>Retry</button></p> : null}
    </>;
}
