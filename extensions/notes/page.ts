interface Context {
    readonly api: string;
}

interface NotesBundle {
    mount(root: HTMLElement): () => void;
}

export function mount(root: HTMLElement, context: Context): () => void {
    let disposed = false;
    let unmount: (() => void) | undefined;
    const bundleUrl = `${context.api}bundle`;
    void (import(bundleUrl) as Promise<NotesBundle>)
        .then((bundle) => {
            if (!disposed) unmount = bundle.mount(root);
        })
        .catch(() => {
            if (!disposed) root.textContent = "Notes could not be loaded.";
        });
    return () => {
        disposed = true;
        unmount?.();
    };
}
