import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    renameSync,
    rmSync,
    statSync,
    writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { HOST_PROTOCOL_VERSION } from "../../src/host/protocol.ts";
import { releaseManifestPath } from "../../src/release/layout.ts";
import {
    RELEASE_ARTIFACT_NAMES,
    RELEASE_LAYOUT_VERSION,
    VERA_PRODUCT_VERSION,
    serializeReleaseManifest,
} from "../../src/release/manifest.ts";
import { writeExternalWrappers, type ReleaseWrapperSources } from "../../src/release/wrappers.ts";

export interface TestReleaseStubOptions {
    readonly releaseRoot: string;
    // Must be on the same filesystem as releaseRoot, so a finished file can be renamed into place.
    readonly scratchDir: string;
    readonly bunPath: string;
    readonly sources: ReleaseWrapperSources;
    readonly platform?: NodeJS.Platform;
}

// Builds the stub in a scratch folder and renames in each file whose bytes or mode differ.
// Parallel test processes exec these wrappers, so never write them in place.
export function ensureTestReleaseStub(options: TestReleaseStubOptions): boolean {
    mkdirSync(options.scratchDir, { recursive: true });
    const fresh = mkdtempSync(join(options.scratchDir, "release-stub-"));
    try {
        writeStub(fresh, options);
        return moveChangedFiles(fresh, options.releaseRoot);
    } finally {
        rmSync(fresh, { recursive: true, force: true });
    }
}

function writeStub(releaseRoot: string, options: TestReleaseStubOptions): void {
    const platform = options.platform ?? process.platform;
    writeFileSync(releaseManifestPath(releaseRoot), serializeReleaseManifest({
        layout_version: RELEASE_LAYOUT_VERSION,
        product_version: VERA_PRODUCT_VERSION,
        source_revision: "test",
        build_id: "vera-test",
        protocol_version: HOST_PROTOCOL_VERSION,
        platform,
        arch: process.arch,
        asset_digest: `sha256:${"00".repeat(32)}`,
        built_at: "2026-08-31T00:00:00.000Z",
        artifacts: [...RELEASE_ARTIFACT_NAMES],
    }));
    writeExternalWrappers(releaseRoot, options.bunPath, options.sources, platform);
}

function moveChangedFiles(fresh: string, releaseRoot: string): boolean {
    mkdirSync(releaseRoot, { recursive: true });
    let replaced = false;
    for (const name of readdirSync(fresh)) {
        const target = join(releaseRoot, name);
        if (sameFile(join(fresh, name), target)) continue;
        renameSync(join(fresh, name), target);
        replaced = true;
    }
    return replaced;
}

function sameFile(fresh: string, current: string): boolean {
    if (!existsSync(current)) return false;
    if (statSync(fresh).mode !== statSync(current).mode) return false;
    return readFileSync(fresh).equals(readFileSync(current));
}
