import {ALL_THEME_TOKENS} from "../../clients/shared/theme-tokens";

export function inDesktopNotesPane(): boolean {
    return window.frameElement?.getAttribute("title") === "Notes editor"
        && window.parent.location.origin === window.location.origin;
}

export function followDesktopTheme(): () => void {
    const parent = window.parent.document.documentElement;
    const root = document.documentElement;
    const sync = () => {
        const style = getComputedStyle(parent);
        for (const token of ALL_THEME_TOKENS) {
            const name = "--vera-" + token;
            const value = style.getPropertyValue(name);
            if (value) root.style.setProperty(name, value);
        }
        root.style.colorScheme = style.colorScheme;
        root.setAttribute("data-color-scheme", style.colorScheme);
        for (const key of ["data-density", "data-reduce-motion"]) {
            const value = parent.getAttribute(key);
            if (value !== null) root.setAttribute(key, value);
        }
    };
    sync();
    const changes = new MutationObserver(sync);
    changes.observe(parent, {attributes:true,attributeFilter:["style","data-density","data-reduce-motion"]});
    return () => changes.disconnect();
}
