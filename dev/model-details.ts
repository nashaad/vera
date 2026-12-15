import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { projectModelDetails } from "../src/model/model-details.ts";
import { projectProviderDirectory } from "../src/providers/model-directory.ts";
import { MODEL_PRICES_SCHEMA_VERSION } from "../src/model/price-list.ts";
import { shippedModelSources } from "../src/providers/definitions.ts";
import { modelSpellings, renderModelSpellings } from "./model-spellings.ts";

const input = process.argv[2];
if (input === undefined) {
    process.stderr.write("usage: bun dev/model-details.ts <api.json> [output]\n");
    process.exitCode = 2;
} else {
    const output = process.argv[3] ?? fileURLToPath(
        new URL("../config/model-details/models.json", import.meta.url),
    );
    const body = JSON.parse(readFileSync(resolve(input), "utf8")) as unknown;
    const providers = projectModelDetails(body, shippedModelSources());
    if (providers === undefined) throw new Error("models.dev input had no provider data");
    const target = resolve(output);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, `${JSON.stringify({
        schema_version: MODEL_PRICES_SCHEMA_VERSION,
        generated_at: new Date().toISOString(),
        providers,
        directory: projectProviderDirectory(body),
    }, null, 2)}\n`);
    if (process.argv[3] === undefined) {
        const spellings = fileURLToPath(new URL("../src/model/model-spellings.ts", import.meta.url));
        writeFileSync(spellings, renderModelSpellings(modelSpellings(body)));
    }
}
