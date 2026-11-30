import type { VeraAnnexDesktopContext } from "../../src/sdk/annex-page-context.ts";

interface Context {
    readonly api: string;
    readonly desktop: VeraAnnexDesktopContext;
}

interface NotesBundle {
    mount(root: HTMLElement, context: Context): () => void;
}

export function mount(root: HTMLElement, context: Context): () => void {
    let disposed = false;
    let unmount: (() => void) | undefined;
    const bundleUrl = `${context.api}bundle`;
    void (import(bundleUrl) as Promise<NotesBundle>)
        .then((bundle) => {
            if (!disposed) unmount = bundle.mount(root, context);
        })
        .catch(() => {
            if (!disposed) root.textContent = "Notes could not be loaded.";
        });
    return () => {
        disposed = true;
        unmount?.();
    };
}
