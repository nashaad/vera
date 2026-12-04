import { CONTEXT_ITEM_SIZE_LIMIT, CONTEXT_TOTAL_SIZE_LIMIT } from "../../../../src/attachments/file-limits.ts";

export type PaneContextItem = { readonly kind: "text"; readonly label: string; readonly text: string } | { readonly kind: "file"; readonly path: string };

export type PaneOffer = { readonly kind: "context"; readonly items: readonly PaneContextItem[] } | { readonly kind: "draft"; readonly text: string };

const MAX_OFFERS = 32;
const MAX_TARGETS = 64;
const encoder = new TextEncoder();
const queues = new Map<string, PaneOffer[]>();
const listeners = new Map<string, Set<() => void>>();

export function paneOfferSize(offer: PaneOffer): number {
    if (offer.kind === "draft") return encoder.encode(offer.text).length;
    return offer.items.reduce((sum, item) => sum + itemSize(item), 0);
}

function itemSize(item: PaneContextItem): number {
    return item.kind === "file"
        ? encoder.encode(item.path).length
        : encoder.encode(item.label).length + encoder.encode(item.text).length;
}

function enqueue(target: string, offers: readonly PaneOffer[]): boolean {
    if (target !== "new" && !(target.startsWith("session:") && target.length > 8 && encoder.encode(target).length <= 1024)) return false;
    if (offers.length === 0) return false;
    const sizes = offers.map(paneOfferSize);
    if (offers.some((offer) => offer.kind === "context" && (offer.items.length === 0 || offer.items.length > MAX_OFFERS
        || offer.items.some((item) => itemSize(item) === 0 || itemSize(item) > CONTEXT_ITEM_SIZE_LIMIT)))
        || offers.some((offer) => offer.kind === "draft" && (paneOfferSize(offer) === 0 || paneOfferSize(offer) > CONTEXT_ITEM_SIZE_LIMIT))) return false;
    const queue = queues.get(target);
    if (queue === undefined && queues.size >= MAX_TARGETS) return false;
    const count = (offer: PaneOffer): number => offer.kind === "draft" ? 1 : offer.items.length;
    if ((queue ?? []).reduce((sum, entry) => sum + count(entry), 0) + offers.reduce((sum, entry) => sum + count(entry), 0) > MAX_OFFERS
        || (queue ?? []).reduce((sum, entry) => sum + paneOfferSize(entry), 0) + sizes.reduce((sum, size) => sum + size, 0) > CONTEXT_TOTAL_SIZE_LIMIT) return false;
    if (queue === undefined) queues.set(target, [...offers]);
    else queue.push(...offers);
    for (const listener of listeners.get(target) ?? []) listener();
    return true;
}

export function enqueuePaneContexts(target: string, items: readonly PaneContextItem[]): boolean {
    if (items.length > MAX_OFFERS) return false;
    return enqueue(target, [{ kind: "context", items: items.map((item) => item.kind === "text"
        ? { kind: "text", label: item.label, text: item.text }
        : { kind: "file", path: item.path }) }]);
}

export function enqueuePaneContext(target: string, item: PaneContextItem): boolean {
    return enqueuePaneContexts(target, [item]);
}

export function enqueuePaneDraft(target: string, text: string): boolean {
    return enqueue(target, [{ kind: "draft", text }]);
}

export function takePaneOffer(target: string): PaneOffer | undefined {
    const queue = queues.get(target);
    const offer = queue?.shift();
    if (queue?.length === 0) queues.delete(target);
    return offer;
}

export function subscribePaneOffers(target: string, listener: () => void): () => void {
    let subscribers = listeners.get(target);
    if (subscribers === undefined) {
        subscribers = new Set();
        listeners.set(target, subscribers);
    }
    subscribers.add(listener);
    return () => {
        subscribers.delete(listener);
        if (subscribers.size === 0) listeners.delete(target);
    };
}
