import { sep } from "node:path";
import { fileURLToPath } from "node:url";

// The panel session has no network and no other page: a request passes only when it resolves to a
// file inside the panel's own build folder. fileURLToPath normalises ".." before the check.
export function panelRequestAllowed(url: string, root: string): boolean {
    let path: string;
    try {
        path = fileURLToPath(url);
    } catch {
        return false;
    }
    if (!path.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(path)) return false;
    const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
    return path === root || path.startsWith(prefix);
}
