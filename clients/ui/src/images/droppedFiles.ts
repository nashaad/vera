// Images dropped or pasted into a composer, so they can be shown before the host has stored them.
// A pasted image lives in memory, so only the newest few are kept.
const MAX_FILES = 8;

const files = new Map<string, File>();

export function rememberDroppedImage(path: string, file: File): void {
    files.delete(path);
    files.set(path, file);
    for (const oldest of files.keys()) {
        if (files.size <= MAX_FILES) break;
        files.delete(oldest);
    }
}

export function droppedImage(path: string): File | undefined {
    return files.get(path);
}

export function forgetDroppedImage(path: string): void {
    files.delete(path);
}

export function readDataUrl(file: File): Promise<string | undefined> {
    return new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : undefined);
        reader.onerror = () => resolve(undefined);
        reader.readAsDataURL(file);
    });
}
