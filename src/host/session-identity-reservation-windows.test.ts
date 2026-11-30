import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reserveSessionIdentity, syncDirectory } from "./session-identity-reservation.ts";

test("@core Windows skips directory fsync and POSIX retains it", async () => {
    const missing = join(tmpdir(), `missing-directory-${crypto.randomUUID()}`);
    await expect(syncDirectory(missing, "win32")).resolves.toBeUndefined();
    await expect(syncDirectory(missing, "darwin")).rejects.toThrow();
    await expect(syncDirectory(missing, "linux")).rejects.toThrow();
});

test("@core session identity reservation persists and rejects competing owners", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-identity-store-"));
    try {
        expect(await reserveSessionIdentity(home, "session-one", "pirate-crow")).toBe("reserved");
        expect(await reserveSessionIdentity(home, "session-one", "pirate-crow")).toBe("owned");
        expect(await reserveSessionIdentity(home, "session-two", "pirate-crow")).toBe("taken");
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});
