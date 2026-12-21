import { join } from "node:path";

import { modelPricesCachePath } from "../model/price-list.ts";

export function pageServerPathsFromHome(veraHome: string): {
    readonly sessionDirectory: string;
    readonly catalogCacheDir: string;
    readonly modelPricesPath: string;
    readonly reviewLogPath: string;
    readonly workflowDirectory: string;
    readonly authStoragePath: string;
} {
    const runtime = join(veraHome, "runtime");
    return {
        sessionDirectory: join(runtime, "sessions"),
        catalogCacheDir: join(runtime, "cache"),
        modelPricesPath: modelPricesCachePath(veraHome),
        reviewLogPath: join(runtime, "logs", "reviewer.jsonl"),
        workflowDirectory: join(veraHome, "workflows"),
        authStoragePath: join(veraHome, "machine", "auth.json"),
    };
}
