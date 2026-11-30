interface Context {
    readonly api: string;
}

export function mount(root: HTMLElement, context: Context): () => void {
    let disposed = false;
    let unmount: (() => void) | undefined;
    void (import(`${context.api}bundle`) as Promise<{ mount: typeof mount }>)
        .then(bundle => { if (!disposed) unmount = bundle.mount(root, context); })
        .catch(() => { if (!disposed) root.textContent = "Markdown source could not be loaded."; });
    return () => { disposed = true; unmount?.(); };
}
