// An extension supervises sessions only as the named copy included with Vera.
import { includedExtensions, type IncludedExtension } from "./included.ts";
import { canonicalExtensionPath } from "./plugin-paths.ts";

export const SESSION_SUPERVISOR_ID = "vera.activmem";

/** An extension as the host loaded it: the id its manifest states and the directory it came from. */
export interface SessionCaller {
    readonly extensionId: string;
    readonly directory: string;
}

export function maySuperviseSessions(
    caller: SessionCaller,
    included: readonly IncludedExtension[] = includedExtensions(),
): boolean {
    // A manifest can claim any id, so the directory has to be the included one too.
    if (caller.extensionId !== SESSION_SUPERVISOR_ID) return false;
    const supervisor = included.find((extension) => extension.id === SESSION_SUPERVISOR_ID);
    return supervisor !== undefined
        && canonicalExtensionPath(caller.directory) === canonicalExtensionPath(supervisor.path);
}
