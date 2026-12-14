import { randomUUID } from "node:crypto";
import { open, rename, rm } from "node:fs/promises";

const MAX_METADATA_BYTES = 256;
const MAX_ROLE_BYTES = 64;
const MAX_NAME_BYTES = 2_048;
const pendingNameWrites = new Map<string, Promise<void>>();

/** The projects role a session was started with. */
export type SessionProjectRole = "coordinator" | "thread";

export interface SessionMetadata {
    readonly archived: boolean;
    /**
     * A role a sidecar written by an earlier build carried. This build keeps
     * the role in its own file, so only a read returns this.
     */
    readonly projectRole?: SessionProjectRole | null;
}

export function sessionMetadataPath(sessionPath: string): string {
    return `${sessionPath}.metadata.json`;
}

/**
 * An older build accepts only `archived` in the sidecar and refuses any other
 * shape, so the migrated role lives beside the session in a file it ignores.
 */
export function sessionProjectRolePath(sessionPath: string): string {
    return `${sessionPath}.project-role.json`;
}

/** A saved name lives beside the session, in a file older builds ignore. */
export function sessionNamePath(sessionPath: string): string {
    return `${sessionPath}.name.json`;
}

export async function readSessionMetadata(sessionPath: string): Promise<SessionMetadata> {
    const path = sessionMetadataPath(sessionPath);
    const text = await readBoundedText(path, MAX_METADATA_BYTES);
    if (text === undefined) return { archived: false };
    let value: unknown;
    try { value = JSON.parse(text); }
    catch { throw new Error(`Invalid session metadata ${path}`); }
    if (typeof value !== "object" || value === null || Array.isArray(value)
        || typeof Reflect.get(value, "archived") !== "boolean") {
        throw new Error(`Invalid session metadata ${path}`);
    }
    const keys = Object.keys(value);
    const role = Reflect.get(value, "projectRole");
    if (
        keys.some((key) => key !== "archived" && key !== "projectRole")
        || (role !== undefined && role !== null && role !== "coordinator" && role !== "thread")
    ) {
        throw new Error(`Invalid session metadata ${path}`);
    }
    return {
        archived: Reflect.get(value, "archived") as boolean,
        ...(role === undefined ? {} : { projectRole: role as SessionProjectRole | null }),
    };
}

/**
 * The stored name, or undefined when no file exists or the file is unreadable
 * or malformed. `null` records that a rename cleared the name, so the listing
 * falls back to the first prompt even when an earlier name sits in the file.
 */
export async function readSessionName(sessionPath: string): Promise<string | null | undefined> {
    const path = sessionNamePath(sessionPath);
    let text: string | undefined;
    try {
        text = await readBoundedText(path, MAX_NAME_BYTES);
    } catch {
        return undefined;
    }
    if (text === undefined) return undefined;
    let value: unknown;
    try { value = JSON.parse(text); }
    catch { return undefined; }
    if (typeof value !== "object" || value === null || Array.isArray(value)
        || Object.keys(value).length !== 1) {
        return undefined;
    }
    const name = Reflect.get(value, "name");
    return typeof name === "string" || name === null ? name : undefined;
}

/**
 * The stored role, or undefined when no file exists or the file is unreadable
 * or malformed. `null` records that the projects record was consulted and gave
 * no role, so it is not asked again. A damaged role file reads as absent so it
 * cannot stop a session from opening.
 */
export async function readSessionProjectRole(
    sessionPath: string,
): Promise<SessionProjectRole | null | undefined> {
    const path = sessionProjectRolePath(sessionPath);
    let text: string | undefined;
    try {
        text = await readBoundedText(path, MAX_ROLE_BYTES);
    } catch {
        return undefined;
    }
    if (text === undefined) return undefined;
    let value: unknown;
    try { value = JSON.parse(text); }
    catch { return undefined; }
    if (typeof value !== "object" || value === null || Array.isArray(value)
        || Object.keys(value).length !== 1) {
        return undefined;
    }
    const role = Reflect.get(value, "role");
    if (role !== null && role !== "coordinator" && role !== "thread") {
        return undefined;
    }
    return role;
}

async function readBoundedText(path: string, maximum: number): Promise<string | undefined> {
    let file;
    try {
        file = await open(path, "r");
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error;
    }
    try {
        const bytes = Buffer.alloc(maximum + 1);
        let bytesRead = 0;
        while (bytesRead < bytes.length) {
            const result = await file.read(bytes, bytesRead, bytes.length - bytesRead, bytesRead);
            if (result.bytesRead === 0) break;
            bytesRead += result.bytesRead;
        }
        if (bytesRead > maximum) throw new Error(`Invalid session metadata ${path}`);
        return bytes.subarray(0, bytesRead).toString("utf8");
    } finally {
        await file.close();
    }
}

/** Writes one metadata file atomically, so a reader sees the old or new file. */
async function writeMetadataFile(path: string, value: unknown): Promise<void> {
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
        const file = await open(temporary, "wx", 0o600);
        try {
            await file.writeFile(JSON.stringify(value), "utf8");
            await file.sync();
        } finally {
            await file.close();
        }
        await rename(temporary, path);
    } finally {
        await rm(temporary, { force: true });
    }
}

export async function readSessionArchived(sessionPath: string): Promise<boolean> {
    return (await readSessionMetadata(sessionPath)).archived;
}

export async function writeSessionArchived(sessionPath: string, archived: boolean): Promise<void> {
    if (typeof archived !== "boolean") throw new Error("Archived state must be a boolean");
    await writeMetadataFile(sessionMetadataPath(sessionPath), { archived });
}

export async function writeSessionName(sessionPath: string, name: string | null): Promise<void> {
    if (typeof name !== "string" && name !== null) {
        throw new Error("Session name must be a string or null");
    }
    const data = JSON.stringify({ name });
    if (Buffer.byteLength(data, "utf8") > MAX_NAME_BYTES) {
        throw new Error(`Invalid session metadata ${sessionNamePath(sessionPath)}`);
    }
    const path = sessionNamePath(sessionPath);
    const previous = pendingNameWrites.get(path) ?? Promise.resolve();
    const write = previous.then(() => writeMetadataFile(path, { name }));
    const settled = write.then(() => {}, () => {});
    pendingNameWrites.set(path, settled);
    try {
        await write;
    } finally {
        if (pendingNameWrites.get(path) === settled) pendingNameWrites.delete(path);
    }
}

export async function writeSessionProjectRole(
    sessionPath: string,
    projectRole: SessionProjectRole | null,
): Promise<void> {
    if (projectRole !== null && projectRole !== "coordinator" && projectRole !== "thread") {
        throw new Error("Project role must be coordinator, thread or null");
    }
    await writeMetadataFile(sessionProjectRolePath(sessionPath), { role: projectRole });
}

/** Removes every file that carries a session's metadata. */
export async function clearSessionMetadata(sessionPath: string): Promise<void> {
    await Promise.all([
        rm(sessionMetadataPath(sessionPath), { force: true }),
        rm(sessionProjectRolePath(sessionPath), { force: true }),
        rm(sessionNamePath(sessionPath), { force: true }),
    ]);
}
