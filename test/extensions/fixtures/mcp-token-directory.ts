import { afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const created: string[] = [];
afterAll(() => {
    for (const directory of created.splice(0)) rmSync(directory, { recursive: true, force: true });
});

export function temporaryDirectory(): string {
    const directory = mkdtempSync(join(tmpdir(), "mcp-tokens-"));
    created.push(directory);
    return directory;
}
