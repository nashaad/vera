#!/usr/bin/env bun
import { createHash, createPublicKey } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

// The public release keys live in three places, because the installers run before any Vera code exists.
// This script writes the same keys to all three and checks that they agree.

const checkout = resolve(import.meta.dir, "..");

interface KeyFile {
    readonly path: string;
    // Everything between these two markers is the key list.
    readonly start: string;
    readonly end: string;
    readonly format: (keys: readonly string[]) => string;
}

const plainPem = (keys: readonly string[]): string => keys.join("");

const TYPESCRIPT: KeyFile = {
    path: "src/release/release-keys.ts",
    start: "    // BEGIN VERA RELEASE KEYS\n",
    end: "    // END VERA RELEASE KEYS\n",
    format: (keys) => keys.map((key) => `    \`${key}\`,\n`).join(""),
};
const SHELL_INSTALLER: KeyFile = {
    path: "scripts/install.sh",
    start: "<<'VERA_RELEASE_KEYS'\n",
    end: "VERA_RELEASE_KEYS\n",
    format: plainPem,
};
const WINDOWS_INSTALLER: KeyFile = {
    path: "scripts/install.ps1",
    start: "$releaseKeys = @'\n",
    end: "'@\n",
    format: plainPem,
};
const KEY_FILES = [TYPESCRIPT, SHELL_INSTALLER, WINDOWS_INSTALLER];

function keyBlock(source: string, file: KeyFile): { readonly from: number; readonly to: number } {
    const marker = source.indexOf(file.start);
    const from = marker + file.start.length;
    const to = source.indexOf(file.end, from);
    if (marker === -1 || to === -1) throw new Error(`${file.path} has no release key block.`);
    return { from, to };
}

function readKeys(source: string, file: KeyFile): string[] {
    const { from, to } = keyBlock(source, file);
    return source.slice(from, to).match(/-----BEGIN PUBLIC KEY-----\n[^-]+-----END PUBLIC KEY-----\n/g) ?? [];
}

function replaceKeys(source: string, file: KeyFile, keys: readonly string[]): string {
    const { from, to } = keyBlock(source, file);
    return source.slice(0, from) + file.format(keys) + source.slice(to);
}

// The shell installer with other keys in place of its own, for a rehearsal feed and for tests.
export function installerWithKeys(installer: string, keys: readonly string[]): string {
    return replaceKeys(installer, SHELL_INSTALLER, keys);
}

export function windowsInstallerWithKeys(installer: string, keys: readonly string[]): string {
    return replaceKeys(installer, WINDOWS_INSTALLER, keys);
}

export function writeReleaseKeys(root: string, keys: readonly string[]): void {
    for (const file of KEY_FILES) {
        const path = join(root, file.path);
        writeFileSync(path, replaceKeys(readFileSync(path, "utf8"), file, keys));
    }
}

// The keys all three files hold. Throws when the files disagree.
export function readReleaseKeys(root: string): readonly string[] {
    const [first, ...others] = KEY_FILES.map((file) => readKeys(readFileSync(join(root, file.path), "utf8"), file));
    if (others.some((keys) => keys.join() !== first!.join())) {
        throw new Error(`${KEY_FILES.map((file) => file.path).join(", ")} do not hold the same release keys.`);
    }
    return first!;
}

// One spelling of an RSA 4096 public key. install.ps1 reads only that size.
export function publicKeyPem(text: string): string {
    if (text.includes("PRIVATE KEY")) throw new Error("That is a private key. Pass the public key file.");
    const key = createPublicKey(text);
    if (key.asymmetricKeyType !== "rsa" || key.asymmetricKeyDetails?.modulusLength !== 4096) {
        throw new Error("A release key must be RSA with 4096 bits.");
    }
    return key.export({ type: "spki", format: "pem" }).toString();
}

// The same value as: openssl pkey -pubin -in FILE -outform DER | openssl dgst -sha256
function fingerprint(pem: string): string {
    return createHash("sha256").update(createPublicKey(pem).export({ type: "spki", format: "der" })).digest("hex");
}

if (import.meta.main) {
    try {
        const [command, ...paths] = Bun.argv.slice(2);
        if (command === "set" && paths.length > 0) {
            writeReleaseKeys(checkout, paths.map((path) => publicKeyPem(readFileSync(path, "utf8"))));
        } else if (command !== "check" || paths.length > 0) {
            throw new Error("usage: release-keys.ts set PUBLIC.pem [BACKUP-PUBLIC.pem] | check");
        }
        const keys = readReleaseKeys(checkout);
        if (keys.length === 0) throw new Error("no release key is set. See docs/installation.md, Release signatures.");
        for (const key of keys) console.log(`release key ${fingerprint(publicKeyPem(key))}`);
    } catch (error) {
        console.error(`release keys: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
    }
}
