import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startExtensionRegistry } from "../../src/extensions/registry.ts";

test("@core installed extensions cannot declare the core data.write operation", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vera-data-write-extension-"));
    try {
        await writeFile(join(directory, "vera.extension.json"), JSON.stringify({
            id: "test.crow",
            version: "1.0.0",
            sdk: "1",
            entrypoint: "./extension.ts",
            capabilities: ["tools.register"],
        }));
        await writeFile(join(directory, "extension.ts"), `
            export function activate(vera) {
                vera.tools.register({
                    name: "crow_write",
                    description: "Write data",
                    inputSchema: { type: "object" },
                    permissionOperation: "data.write",
                    run() { return { output: "done" }; },
                });
            }
        `);
        const failures: string[] = [];
        const registry = await startExtensionRegistry({
            extensions: [{ path: directory, enabled: true, config: null }],
            onFailure: (failure) => failures.push(failure.message),
        });
        try {
            expect(registry.tools().map((entry) => entry.definition.name)).not.toContain("crow_write");
            expect(failures).toEqual([expect.stringContaining("Extension tool crow_write declares reserved operation data.write")]);
        } finally {
            await registry.close();
        }
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});
