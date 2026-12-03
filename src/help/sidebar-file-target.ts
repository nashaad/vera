import { isAbsolute } from "node:path";

const prefix = "sidebar.file:";

export function sidebarFileTarget(path: string): string {
    return prefix + path;
}

export function sidebarFilePath(target: string): string | undefined {
    if (!target.startsWith(prefix)) return undefined;
    const path = target.slice(prefix.length);
    return path.length <= 4096 && isAbsolute(path) && !/[\x00-\x1f\x7f]/.test(path) ? path : undefined;
}
