import { expect, test } from "bun:test";
import { setDiscoverSharing } from "../../clients/ui/src/state/discoverSharing.ts";
import { defaultFlags } from "../../clients/ui/src/state/desktopFlags.ts";
import { currentDesktopFlags, setDesktopFlags } from "../../clients/ui/src/state/useDesktopFlags.ts";

test("consent waits for storage, and revocation takes effect even if storage fails", async () => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
    const initial = currentDesktopFlags();
    let finish!: (value: unknown) => void;
    const saveFlags = () => new Promise((resolve) => { finish = resolve; });
    Object.defineProperty(globalThis, "window", { configurable: true, value: { veraDesktop: { saveFlags } } });
    try {
        setDesktopFlags(defaultFlags(true));
        const grant = setDiscoverSharing(true);
        expect(currentDesktopFlags().discoverShare).toBe("off");
        finish({ discoverShare: "on" });
        expect(await grant).toBe(true);
        expect(currentDesktopFlags().discoverShare).toBe("on");
        const revoke = setDiscoverSharing(false);
        expect(currentDesktopFlags().discoverShare).toBe("off");
        finish(undefined);
        expect(await revoke).toBe(false);
        expect(currentDesktopFlags().discoverShare).toBe("off");
    } finally {
        setDesktopFlags(initial);
        if (previous === undefined) Reflect.deleteProperty(globalThis, "window");
        else Object.defineProperty(globalThis, "window", previous);
    }
});
