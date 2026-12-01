import type { ArcOperationError } from "./operations.ts";

export function arcUnavailableError(error: unknown): ArcOperationError {
    const code = error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
    let message = "Arc operation failed";
    if (typeof code === "string") {
        if (code === "SQLITE_READONLY" || code.startsWith("SQLITE_READONLY_")) {
            message = "The Arc store is read-only. Make it writable, then restart the host.";
        } else if (code === "SQLITE_FULL" || code.startsWith("SQLITE_FULL_")) {
            message = "The disk containing the Arc store is full. Free disk space and try again.";
        } else if (code === "SQLITE_IOERR" || code.startsWith("SQLITE_IOERR_")) {
            message = "The Arc store encountered a disk I/O error. If the store file was moved, replaced or deleted, restart the host. Otherwise, check the disk and try again.";
        }
    }
    return { code: "unavailable", message };
}
