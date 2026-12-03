import { ArcStoreError } from "./errors.ts";
import type { ImportCount, ImportResult } from "./types.ts";

function emptyCount(): ImportCount {
    return { imported: 0, skipped: 0, skippedByReason: Object.create(null) as Record<string, number> };
}

export function importCounts(): ImportResult {
    return {
        projects: emptyCount(), tasks: emptyCount(), todos: emptyCount(), dependencies: emptyCount(),
        comments: emptyCount(), bodyVersions: emptyCount(), bodyHistoryTasks: emptyCount(),
        savedFilters: emptyCount(), events: emptyCount(),
    };
}

export function skipImport(count: ImportCount, reason: string): void {
    if (Buffer.byteLength(reason) > 256) throw new ArcStoreError("too_large", "Import skip reason is too long");
    if (!Object.hasOwn(count.skippedByReason, reason) && Object.keys(count.skippedByReason).length >= 200) {
        throw new ArcStoreError("too_large", "Too many import skip reasons");
    }
    count.skipped++;
    count.skippedByReason[reason] = (count.skippedByReason[reason] ?? 0) + 1;
}
