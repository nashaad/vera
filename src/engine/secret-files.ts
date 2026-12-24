import { secretFileRefusal } from "../tools/home-secrets.ts";
import { isInSecretPlace, SECRET_FILE_GLOBS } from "../tools/secret-file-names.ts";
import { pathBasenameMatchesGlob } from "./permission-grants.ts";

/** Whether a real path is one of those files, or one of a Vera home's own. */
export function isSecretFile(realPath: string): boolean {
    return SECRET_FILE_GLOBS.some((glob) => pathBasenameMatchesGlob(glob, realPath))
        || isInSecretPlace(realPath)
        || secretFileRefusal(realPath, realPath) !== undefined;
}
