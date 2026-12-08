import { join } from "node:path";

// The sandbox denies writes to the repo's Vera settings file.
export function repoVeraConfigPath(repoRoot: string): string {
    return join(repoRoot, ".vera", "config.json");
}

// The sandbox denies writes beneath the repo's rules directory.
export function repoRulesDirectory(repoRoot: string): string {
    return join(repoRoot, ".vera", "rules");
}
