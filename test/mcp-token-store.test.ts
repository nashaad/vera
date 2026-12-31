import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { TokenStore } from "../extensions/mcp/tokens.ts";
import { temporaryDirectory } from "./extensions/fixtures/mcp-token-directory.ts";

const token = (accessToken: string) => ({
    accessToken,
    tokenEndpoint: "https://example.test/token",
    clientId: "client",
    resource: "https://example.test/mcp",
});

function everyFile(directory: string): string {
    return readdirSync(directory)
        .map((name) => readFileSync(join(directory, name), "utf8"))
        .join("\n");
}

test("a corrupt store is repaired from its backup and survives the next write", () => {
    const directory = temporaryDirectory();
    const primary = join(directory, "tokens.json");
    const store = new TokenStore(directory);
    store.write("one", token("secret-one"));
    writeFileSync(primary, "{not json");

    expect(store.read("one")?.accessToken).toBe("secret-one");
    expect(store.read("one")?.accessToken).toBe("secret-one");
    store.write("two", token("secret-two"));

    expect(store.read("one")?.accessToken).toBe("secret-one");
    expect(readFileSync(`${primary}.bak`, "utf8")).toContain("secret-one");
    if (process.platform !== "win32") {
        expect(statSync(primary).mode & 0o777).toBe(0o600);
    }
});

test("deleting a sign-in leaves no copy of its secret", () => {
    const directory = temporaryDirectory();
    const store = new TokenStore(directory);
    store.write("one", token("secret-one"));
    writeFileSync(join(directory, "tokens.json.corrupt-2026"), "{ secret-one");
    writeFileSync(join(directory, ".tokens.json.1234.tmp"), "{ secret-one");

    expect(store.delete("one")).toBe(true);
    expect(everyFile(directory)).not.toContain("secret-one");
});

test("a backup that cannot be replaced is removed, not left with a deleted secret", () => {
    const directory = temporaryDirectory();
    const store = new TokenStore(directory);
    store.write("one", token("secret-one"));
    const backup = join(directory, "tokens.json.bak");
    const rename = fs.renameSync;
    const spy = spyOn(fs, "renameSync").mockImplementation((from, to) => {
        if (to === backup) throw new Error("backup refused");
        rename(from, to);
    });
    try {
        store.delete("one");
    } finally {
        spy.mockRestore();
    }
    expect(everyFile(directory)).not.toContain("secret-one");
});
