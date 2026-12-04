import { CONTEXT_ITEM_SIZE_LIMIT } from "../../src/attachments/file-limits.ts";

import { setupDesktopPageContext } from "./desktop-page-context.ts";

export function setupBuiltinPaneContext(root: HTMLElement, title: string): () => void {
    const context = setupDesktopPageContext();
    context.desktop.setContextProvider(() => {
        const label = `shown ${title}`;
        const encoder = new TextEncoder();
        let size = encoder.encode(label).length;
        const lines: string[] = [];
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
            const parent = node.parentElement;
            if (parent === null || !parent.checkVisibility() || parent.closest("[aria-hidden='true']") !== null) continue;
            const text = node.textContent?.trim();
            if (text === undefined || text.length === 0) continue;
            size += encoder.encode(text).length + (lines.length === 0 ? 0 : 1);
            if (size > CONTEXT_ITEM_SIZE_LIMIT) throw new Error("This page is too large to add to context.");
            lines.push(text);
        }
        return lines.length === 0 ? undefined : { label, text: lines.join("\n") };
    });
    return context.dispose;
}
