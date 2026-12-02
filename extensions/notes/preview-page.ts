import type { VeraAnnexBrowserContext } from "../../src/sdk/annex-pages.ts";

export function mount(root: HTMLElement, context: VeraAnnexBrowserContext): () => void {
    const frame = document.createElement("iframe");
    frame.title = "Notes editor";
    frame.style.cssText = "display:block;width:100%;height:100vh;border:0";
    frame.src = context.api + "editor";
    root.append(frame);
    return () => frame.remove();
}
