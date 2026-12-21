import { useLayoutEffect, useRef, type RefObject } from "react";

import { attachPageServerTheme } from "./page-server-theme.ts";

export function usePageServerTheme(
    frame: RefObject<HTMLIFrameElement | null>,
    pageServerUrl: string,
    entry: string,
    visible: boolean,
    round: number,
): { readonly loaded: () => void } {
    const loaded = useRef<() => void>(() => {});
    useLayoutEffect(() => {
        const element = frame.current;
        if (element === null) return;
        if (!visible || window.veraDesktop === undefined) {
            element.removeAttribute("data-page-server-theme-pending");
            return;
        }
        const registration = attachPageServerTheme(element, pageServerUrl);
        loaded.current = registration.loaded;
        return () => {
            loaded.current = () => {};
            registration.dispose();
        };
    }, [frame, pageServerUrl, entry, visible, round]);
    return { loaded: () => loaded.current() };
}
