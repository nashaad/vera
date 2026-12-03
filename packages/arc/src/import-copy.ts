import { accessSync, constants, copyFileSync, statSync, type BigIntStats } from "node:fs";
import { ArcStoreError } from "./errors.ts";

function cannotRead(path: string): ArcStoreError {
    return new ArcStoreError("invalid_request", `Cannot read Arc source: ${path}`);
}

function state(path: string, displayPath: string): BigIntStats | null {
    try {
        return statSync(path, { bigint: true });
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        if (["EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) throw cannotRead(displayPath);
        throw error;
    }
}

function sameState(left: BigIntStats | null, right: BigIntStats | null): boolean {
    if (!left || !right) return left === right;
    return left.dev === right.dev && left.ino === right.ino && left.size === right.size
        && left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs;
}

export function copyImportSource(
    source: string,
    destination: string,
    copy: (source: string, destination: string) => void = copyFileSync,
    displaySource = source,
): void {
    const sourceWal = `${source}-wal`;
    const displayPath = (path: string) => path === sourceWal ? `${displaySource}-wal` : displaySource;
    const before = state(source, displaySource);
    const beforeWal = state(sourceWal, `${displaySource}-wal`);
    if (!before) throw new ArcStoreError("not_found", `Arc source not found: ${displaySource}`);
    for (const [path, info] of [[source, before], [sourceWal, beforeWal]] as const) {
        if (!info) continue;
        try {
            accessSync(path, constants.R_OK);
        } catch (error) {
            if (["EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) throw cannotRead(displayPath(path));
            throw error;
        }
    }
    const changed = () => !sameState(before, state(source, displaySource)) || !sameState(beforeWal, state(sourceWal, `${displaySource}-wal`));
    try {
        copy(source, destination);
        if (beforeWal) copy(sourceWal, `${destination}-wal`);
    } catch (error) {
        if (changed()) throw new ArcStoreError("conflict", "Arc source changed during import; retry with a consistent snapshot");
        const failure = error as NodeJS.ErrnoException;
        if (["EACCES", "EPERM"].includes(failure.code ?? "")) {
            for (const path of [source, ...(beforeWal ? [sourceWal] : [])]) {
                try {
                    accessSync(path, constants.R_OK);
                } catch (accessError) {
                    if (["EACCES", "EPERM"].includes((accessError as NodeJS.ErrnoException).code ?? "")) throw cannotRead(displayPath(path));
                    throw accessError;
                }
            }
        }
        throw error;
    }
    if (changed()) throw new ArcStoreError("conflict", "Arc source changed during import; retry with a consistent snapshot");
}
