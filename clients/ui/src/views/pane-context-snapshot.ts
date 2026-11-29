import { CONTEXT_ITEM_SIZE_LIMIT } from "../../../../src/attachments/file-limits.ts";
import type { PaneContextItem } from "../composer/pane-context.ts";

const encoder = new TextEncoder();

export class PaneSnapshot {
    private readonly parts: string[] = [];
    private size: number;

    constructor(private readonly label: string) {
        this.size = encoder.encode(label).length;
    }

    add(text: string): void {
        if (text.length > CONTEXT_ITEM_SIZE_LIMIT) throw new Error(`${this.label} is too large to add to chat (limit 64 KiB).`);
        const size = encoder.encode(text).length;
        if (this.size + size > CONTEXT_ITEM_SIZE_LIMIT) throw new Error(`${this.label} is too large to add to chat (limit 64 KiB).`);
        this.size += size;
        this.parts.push(text);
    }

    item(): Extract<PaneContextItem, { readonly kind: "text" }> {
        return { kind: "text", label: this.label, text: this.parts.join("") };
    }
}

export function filePaneContext(path: string, dirty: boolean): PaneContextItem {
    if (dirty) throw new Error("Save this file before adding it to chat.");
    return { kind: "file", path };
}
