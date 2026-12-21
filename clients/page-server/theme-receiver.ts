import { ALL_THEME_TOKENS } from "../shared/theme-tokens.ts";

const CHANNEL = "vera-page-server-theme-v1";
const ALLOWED = new Set<string>(ALL_THEME_TOKENS.map((token) => `--vera-${token}`));
const UNSAFE = /url\s*\(|image-set\s*\(|[;{}\\]/i;
const MAX_VALUE_LENGTH = 512;

export function setupThemeReceiver(target: Window = window): () => void {
    if (target.parent === target) return () => {};
    const root = target.document.documentElement;
    let disposed = false;
    const announce = (): void => {
        if (!disposed) target.parent.postMessage({ channel: CHANNEL, kind: "available" }, "file://");
    };
    const onMessage = (event: MessageEvent): void => {
        if (event.source !== target.parent || event.origin !== "file://") return;
        const message = event.data;
        if (message === null || typeof message !== "object" || message.channel !== CHANNEL || message.kind !== "theme") return;
        if (!Number.isSafeInteger(message.serial) || message.serial < 0) return;
        if ((message.scheme !== "dark" && message.scheme !== "light")
            || !["compact", "default", "comfortable"].includes(message.density)
            || (message.reduceMotion !== "true" && message.reduceMotion !== "false")
            || message.tokens === null || typeof message.tokens !== "object" || Array.isArray(message.tokens)) return;
        const entries = Object.entries(message.tokens);
        if (entries.length > ALLOWED.size) return;
        for (const [name, value] of entries) {
            if (!ALLOWED.has(name) || typeof value !== "string" || value.length === 0 || value.length > MAX_VALUE_LENGTH || UNSAFE.test(value)) continue;
            root.style.setProperty(name, value);
        }
        root.style.setProperty("color-scheme", message.scheme);
        root.setAttribute("data-density", message.density);
        root.setAttribute("data-reduce-motion", message.reduceMotion);
        root.removeAttribute("data-theme-pending");
        target.parent.postMessage({ channel: CHANNEL, kind: "applied", serial: message.serial }, "file://");
    };
    const onVisibility = (): void => { if (target.document.visibilityState === "visible") announce(); };
    target.addEventListener("message", onMessage);
    target.addEventListener("pageshow", announce);
    target.document.addEventListener("visibilitychange", onVisibility);
    announce();
    return () => {
        disposed = true;
        target.removeEventListener("message", onMessage);
        target.removeEventListener("pageshow", announce);
        target.document.removeEventListener("visibilitychange", onVisibility);
    };
}
