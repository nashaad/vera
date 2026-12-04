import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";

import { CONTEXT_ITEM_SIZE_LIMIT, CONTEXT_TOTAL_SIZE_LIMIT, FILE_COUNT_LIMIT } from "../../../../src/attachments/file-limits.ts";
import { subscribePaneOffers, takePaneOffer, type PaneContextItem } from "./pane-context.ts";

export interface PaneTextContext {
    readonly id: string;
    readonly label: string;
    readonly text: string;
}

export interface PaneOffersOptions {
    readonly target: string | undefined;
    readonly active: boolean;
    readonly items: readonly PaneTextContext[];
    readonly setItems: Dispatch<SetStateAction<readonly PaneTextContext[]>>;
    readonly otherCount: number;
    readonly fileBusy: boolean;
    readonly addFilesAtomic: (paths: readonly string[], textCount: number, commitText: () => boolean) => Promise<void>;
    readonly onDraft: (text: string) => void;
    readonly onNotice: (message: string) => void;
}

const encoder = new TextEncoder();
let nextId = 1;

export function appendPaneContexts(text: string, items: readonly PaneTextContext[]): string {
    if (items.length === 0) return text;
    const content = items.map((item) => `${item.label}:\n${item.text}`).join("\n\n");
    return `${text}${text.length === 0 ? "" : "\n\n"}Attached context:\n\n${content}`;
}

export function paneContextNotice(item: Pick<PaneTextContext, "label" | "text">, items: readonly PaneTextContext[], otherCount: number): string | undefined {
    return paneBatchNotice([{ kind: "text", ...item }], items, otherCount);
}

export function paneBatchNotice(batch: readonly PaneContextItem[], items: readonly PaneTextContext[], otherCount: number): string | undefined {
    if (otherCount + items.length + batch.length > FILE_COUNT_LIMIT) return `A message can have up to ${FILE_COUNT_LIMIT} attachments.`;
    let total = items.reduce((sum, current) => sum + encoder.encode(current.label).length + encoder.encode(current.text).length, 0);
    for (const item of batch) {
        if (item.kind !== "text") continue;
        const size = encoder.encode(item.label).length + encoder.encode(item.text).length;
        if (size > CONTEXT_ITEM_SIZE_LIMIT) return "This context item is too large to attach.";
        total += size;
    }
    if (total > CONTEXT_TOTAL_SIZE_LIMIT) return "These context items are too large to attach together.";
    return undefined;
}

export function usePaneOffers(options: PaneOffersOptions): void {
    const { target, active, items, setItems, otherCount, fileBusy, addFilesAtomic, onDraft, onNotice } = options;
    const latest = useRef({ items, otherCount });
    latest.current = { items, otherCount };
    const [version, setVersion] = useState(0);
    const working = useRef(false);
    useEffect(() => {
        if (target === undefined || !active) return undefined;
        return subscribePaneOffers(target, () => setVersion((value) => value + 1));
    }, [target, active]);
    useEffect(() => {
        if (target === undefined || !active || fileBusy || working.current) return;
        const offer = takePaneOffer(target);
        if (offer === undefined) return;
        if (offer.kind === "draft") {
            onDraft(offer.text);
        } else {
            const batch = offer.items;
            const notice = paneBatchNotice(batch, items, otherCount);
            if (notice !== undefined) onNotice(notice);
            else {
                const texts = batch.filter((item): item is Extract<PaneContextItem, { kind: "text" }> => item.kind === "text");
                const paths = batch.filter((item): item is Extract<PaneContextItem, { kind: "file" }> => item.kind === "file").map((item) => item.path);
                const commitText = (): boolean => {
                    const current = latest.current;
                    const problem = paneBatchNotice(batch, current.items, current.otherCount);
                    if (problem !== undefined) { onNotice(problem); return false; }
                    const added = texts.map((item) => ({ id: String(nextId++), label: item.label, text: item.text }));
                    latest.current = { ...current, items: [...current.items, ...added] };
                    setItems((previous) => [...previous, ...added]);
                    return true;
                };
                if (paths.length > 0) {
                    working.current = true;
                    void addFilesAtomic(paths, texts.length, commitText).finally(() => {
                        working.current = false;
                        setVersion((value) => value + 1);
                    });
                    return;
                }
                commitText();
            }
        }
        setVersion((value) => value + 1);
    }, [target, active, items, setItems, otherCount, fileBusy, addFilesAtomic, onDraft, onNotice, version]);
}
