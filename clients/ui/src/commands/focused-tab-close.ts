// Views that hold their own tabs register here, so Close Tab closes the tab of the view that has focus.
export type FocusedTabClose = () => boolean | Promise<boolean>;

const closers = new Map<HTMLElement, FocusedTabClose>();

export function registerFocusedTabClose(element: HTMLElement, close: FocusedTabClose): () => void {
    closers.set(element, close);
    return () => {
        if (closers.get(element) === close) closers.delete(element);
    };
}

// A focused iframe is the document's active element, so a frame registers its own element.
export function focusedTabClose(active: Element | null = globalThis.document?.activeElement ?? null): FocusedTabClose | undefined {
    if (active === null) return undefined;
    let owner: HTMLElement | undefined;
    for (const element of closers.keys()) {
        if (element !== active && !element.contains(active)) continue;
        if (owner === undefined || owner.contains(element)) owner = element;
    }
    return owner === undefined ? undefined : closers.get(owner);
}
