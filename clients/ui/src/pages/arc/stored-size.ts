// Pane sizes the user has dragged, in pixels. Null means the pane keeps its default size.
export function readSize(key: string): number | null {
    try {
        const value = Number(localStorage.getItem(key));
        return Number.isFinite(value) && value > 0 ? value : null;
    } catch { return null; }
}

export function storeSize(key: string, size: number | null) {
    try {
        if (size === null) localStorage.removeItem(key);
        else localStorage.setItem(key, String(size));
    } catch {}
}
