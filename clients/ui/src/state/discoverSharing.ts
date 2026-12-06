import { parseFlags } from "./desktopFlags.ts";
import { currentDesktopFlags, setDesktopFlags } from "./useDesktopFlags.ts";

export async function setDiscoverSharing(share: boolean): Promise<boolean> {
    const bridge = window.veraDesktop;
    if (!share) setDesktopFlags({ ...currentDesktopFlags(), discoverShare: "off" });
    if (bridge === undefined) return false;
    const saved = await bridge.saveFlags({ discoverShare: share ? "on" : "off" }).catch(() => undefined);
    if (saved === undefined) return false;
    const flags = parseFlags(saved, currentDesktopFlags());
    setDesktopFlags(flags);
    return flags.discoverShare === (share ? "on" : "off");
}
