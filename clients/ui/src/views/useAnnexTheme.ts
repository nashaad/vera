import { useLayoutEffect, useRef, type RefObject } from "react";

import { attachAnnexTheme } from "./annex-theme.ts";

export function useAnnexTheme(
    frame: RefObject<HTMLIFrameElement | null>,
    annexUrl: string,
    entry: string,
    visible: boolean,
    round: number,
): { readonly loaded: () => void } {
    const loaded = useRef<() => void>(() => {});
    useLayoutEffect(() => {
        const element = frame.current;
        if (element === null) return;
        if (!visible || window.veraDesktop === undefined) {
            element.removeAttribute("data-annex-theme-pending");
            return;
        }
        const registration = attachAnnexTheme(element, annexUrl);
        loaded.current = registration.loaded;
        return () => {
            loaded.current = () => {};
            registration.dispose();
        };
    }, [frame, annexUrl, entry, visible, round]);
    return { loaded: () => loaded.current() };
}
