import { join } from "node:path";

export const INCLUDED_EXTENSIONS = ["vscode-theme-import", "browser-annotate", "local-html-preview"]
    .map((name) => join(import.meta.dir, "..", "..", "extensions", name));
