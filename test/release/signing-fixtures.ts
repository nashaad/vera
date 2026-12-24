import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { formatSums, SIGNATURE_NAME, SIGNED_SUMS_NAME } from "../../src/release/signed-sums.ts";
import { installerWithKeys } from "../../scripts/release-keys.ts";

// A throwaway key pair for this test process. The real private key is never in the repo.
const pair = generateKeyPairSync("rsa", { modulusLength: 4096 });
export const TEST_PUBLIC_KEY = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
export const TEST_KEYS = [TEST_PUBLIC_KEY];

export function signText(text: string): Uint8Array {
    return new Uint8Array(sign("sha256", Buffer.from(text), pair.privateKey));
}

export function sha256Of(path: string): string {
    return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export interface SignedList {
    readonly text: string;
    readonly signature: Uint8Array;
}

export function signedList(version: string, sums: Record<string, string>): SignedList {
    const text = formatSums(version, new Map(Object.entries(sums)));
    return { text, signature: signText(text) };
}

// Puts SHA256SUMS and SHA256SUMS.sig for a release into a folder that a test feed serves.
export function writeSignedList(directory: string, version: string, sums: Record<string, string>): void {
    const { text, signature } = signedList(version, sums);
    writeFileSync(join(directory, SIGNED_SUMS_NAME), text);
    writeFileSync(join(directory, SIGNATURE_NAME), signature);
}

// A copy of scripts/install.sh that trusts only the test key.
export function writeTestInstaller(directory: string): string {
    const source = readFileSync(resolve(import.meta.dir, "../../scripts/install.sh"), "utf8");
    const path = join(directory, "install.sh");
    writeFileSync(path, installerWithKeys(source, TEST_KEYS));
    return path;
}
