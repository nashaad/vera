import { verify } from "node:crypto";

import { DownloadStatusError, fetchBytes, releaseAssetBase, type DownloadOptions } from "./download.ts";
import { RELEASE_KEYS } from "./release-keys.ts";

export const SIGNED_SUMS_NAME = "SHA256SUMS";
export const SIGNATURE_NAME = "SHA256SUMS.sig";
const MAX_SUMS_BYTES = 64 * 1024;

// The SHA-256 sum of each file in one release, by file name.
export type ReleaseSums = ReadonlyMap<string, string>;

// Fetches and checks the list on the first call, and returns the same list after that.
export type SignedSums = () => Promise<ReleaseSums>;

export interface SignedSumsOptions extends DownloadOptions {
    readonly tag: string;
    readonly version: string;
}

// The list a release key signs. The version is part of it, so a list signed for one release is refused for another.
export function formatSums(version: string, sums: ReleaseSums): string {
    const lines = [...sums].map(([name, sum]) => `${sum}  ${name}`);
    return `${[headerFor(version), ...lines].join("\n")}\n`;
}

export function parseSums(text: string, version: string): ReleaseSums {
    const [header, ...lines] = text.trimEnd().split("\n");
    if (header !== headerFor(version)) {
        throw new Error(`The signed checksum list is not for Vera ${version}. Nothing was installed.`);
    }
    const sums = new Map<string, string>();
    for (const line of lines) {
        const match = /^([0-9a-f]{64})  ([A-Za-z0-9._-]+)$/.exec(line);
        if (match === null || sums.has(match[2]!)) {
            throw new Error(`The signed checksum list for Vera ${version} is malformed. Nothing was installed.`);
        }
        sums.set(match[2]!, match[1]!);
    }
    return sums;
}

function headerFor(version: string): string {
    return `# Vera release ${version}`;
}

export function signedByReleaseKey(content: Uint8Array, signature: Uint8Array, keys: readonly string[]): boolean {
    return keys.some((key) => verify("sha256", content, key, signature));
}

// An update that only switches to files checked by an earlier run never asks for the list.
export function signedSumsFor(options: SignedSumsOptions): SignedSums {
    let fetched: Promise<ReleaseSums> | undefined;
    return () => fetched ??= fetchSignedSums(options);
}

// Downloads a release's checksum list and returns it only when a release key signed it for this version.
export async function fetchSignedSums(options: SignedSumsOptions): Promise<ReleaseSums> {
    const keys = options.releaseKeys ?? RELEASE_KEYS;
    if (keys.length === 0) {
        throw new Error("This build of Vera has no release signing key, so it cannot check an update. Nothing was installed.");
    }
    const base = releaseAssetBase(options, options.tag);
    let content: Uint8Array;
    let signature: Uint8Array;
    try {
        content = await fetchBytes(`${base}/${SIGNED_SUMS_NAME}`, options, MAX_SUMS_BYTES);
        signature = await fetchBytes(`${base}/${SIGNATURE_NAME}`, options, MAX_SUMS_BYTES);
    } catch (error) {
        if (error instanceof DownloadStatusError && error.status === 404) {
            throw new Error(`Vera ${options.version} is not signed, so it was not installed.`);
        }
        throw error;
    }
    if (!signedByReleaseKey(content, signature, keys)) {
        throw new Error(`The signature on Vera ${options.version} does not match a Vera release key. Nothing was installed.`);
    }
    return parseSums(new TextDecoder().decode(content), options.version);
}
