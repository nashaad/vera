import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startClientExtensionRegistry, type ClientExtensionRegistryFailure } from "../../src/extensions/client-registry.ts";

test("@core client extension bundle failures report the underlying error", async () => {
    const extension = mkdtempSync(join(tmpdir(), "vera-client-bundle-error-"));
    try {
        writeFileSync(join(extension, "vera.extension.json"), JSON.stringify({
            id: "client.broken",
            version: "1.0.0",
            sdk: "1",
            entrypoint: "./extension.ts",
            capabilities: ["client.commands.register"],
        }));
        writeFileSync(join(extension, "extension.ts"), [
            'import "./missing-pirate-crow-module";',
            "export function activateClient() {}",
        ].join("\n"));
        const failures: ClientExtensionRegistryFailure[] = [];
        const registry = await startClientExtensionRegistry({
            extensions: [{ path: extension, enabled: true, config: null }],
            preferences: { async get() { return undefined; }, async set() {}, async delete() {} },
            modelSettings: {
                current: () => undefined,
                async update() { return { status: "rejected", reason: "unavailable" }; },
                subscribe: () => () => {},
            },
            picker: { async request() { return { outcome: "cancelled" }; } },
            notice: { post() {} },
            onFailure: (failure) => failures.push(failure),
        });
        try {
            expect(failures).toHaveLength(1);
            expect(failures[0]?.message).toContain("missing-pirate-crow-module");
            expect(failures[0]?.message).toContain("extension.ts");
            expect(failures[0]?.message).not.toBe("Bundle failed");
        } finally {
            await registry.close();
        }
    } finally {
        rmSync(extension, { recursive: true, force: true });
    }
});
