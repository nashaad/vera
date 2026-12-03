import { expect, test } from "bun:test";
import {
    chmodSync,
    mkdirSync,
    mkdtempSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    RELEASE_ANNEX_NAME,
    RELEASE_CLI_NAME,
    RELEASE_HOST_NAME,
    RELEASE_SESSION_WORKER_NAME,
    RELEASE_SUPERVISOR_NAME,
    RELEASE_WORKER_NAME,
    releaseDirectory,
} from "../../src/release/layout.ts";
import {
    RELEASE_ARTIFACT_NAMES,
    RELEASE_LAYOUT_VERSION,
    VERA_PRODUCT_VERSION,
    serializeReleaseManifest,
} from "../../src/release/manifest.ts";
import { ARC_RUNTIME_FILES, digestPackedAnnex, verifyArcRuntime, verifyPackedRelease } from "../../src/release/verify.ts";

function writeAnnex(releaseRoot: string, buildId: string): void {
    const annex = join(releaseRoot, "annex");
    mkdirSync(annex, { recursive: true });
    writeFileSync(join(annex, "index.html"), "<html></html>\n");
    writeFileSync(join(annex, "main.js"), "console.log(1);\n");
    writeFileSync(join(annex, "styles.css"), "body{}\n");
    writeFileSync(join(annex, "build-id"), `${buildId}\n`);
}

function writeWrappers(releaseRoot: string): void {
    for (const name of [
        RELEASE_CLI_NAME,
        RELEASE_HOST_NAME,
        RELEASE_WORKER_NAME,
        RELEASE_SESSION_WORKER_NAME,
        RELEASE_ANNEX_NAME,
        RELEASE_SUPERVISOR_NAME,
    ]) {
        const path = join(releaseRoot, name);
        writeFileSync(path, "#!/bin/sh\nexit 0\n", { encoding: "utf8", mode: 0o755 });
        chmodSync(path, 0o755);
    }
}

function writeRuntime(releaseRoot: string): void {
    for (const entry of [
        "clients",
        "config",
        "docs",
        "extensions",
        "src",
        "node_modules",
    ]) {
        mkdirSync(join(releaseRoot, entry), { recursive: true });
    }
    mkdirSync(join(releaseRoot, "clients", "cli"), { recursive: true });
    mkdirSync(join(releaseRoot, "clients", "host"), { recursive: true });
    mkdirSync(join(releaseRoot, "src", "annex"), { recursive: true });
    writeFileSync(join(releaseRoot, "clients", "cli", "main.ts"), "export {}\n");
    writeFileSync(join(releaseRoot, "clients", "host", "main.ts"), "export {}\n");
    writeFileSync(join(releaseRoot, "clients", "host", "session-worker.ts"), "export {}\n");
    writeFileSync(join(releaseRoot, "src", "annex", "main.ts"), "export {}\n");
    writeFileSync(join(releaseRoot, "docs", "index.md"), "# Vera manual\n");
    writeFileSync(join(releaseRoot, "index.ts"), "export {}\n");
    writeFileSync(join(releaseRoot, "package.json"), "{}\n");
    writeFileSync(join(releaseRoot, "tsconfig.json"), "{}\n");
    writeFileSync(join(releaseRoot, "bunfig.toml"), "");
}

function writeArcRuntime(releaseRoot: string): void {
    mkdirSync(join(releaseRoot, "packages", "arc", "src"), { recursive: true });
    for (const path of ARC_RUNTIME_FILES) {
        writeFileSync(join(releaseRoot, path), "");
    }
}

function writeManifest(releaseRoot: string, buildId: string, digest: string): void {
    writeFileSync(join(releaseRoot, "manifest.json"), serializeReleaseManifest({
        layout_version: RELEASE_LAYOUT_VERSION,
        product_version: VERA_PRODUCT_VERSION,
        source_revision: "abc",
        build_id: buildId,
        protocol_version: 1,
        platform: "darwin",
        arch: "arm64",
        asset_digest: digest,
        built_at: "2026-08-31T00:00:00.000Z",
        artifacts: [...RELEASE_ARTIFACT_NAMES],
    }));
}

function writeCompleteRelease(prefix: string, buildId: string): string {
    const root = releaseDirectory(buildId, prefix);
    mkdirSync(root, { recursive: true });
    writeAnnex(root, buildId);
    writeWrappers(root);
    writeRuntime(root);
    writeManifest(root, buildId, digestPackedAnnex(join(root, "annex")));
    return root;
}

test("verifyPackedRelease accepts a complete release under the prefix", () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-verify-ok-"));
    try {
        const root = writeCompleteRelease(prefix, "vera-ok");
        verifyPackedRelease(root, prefix);
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

test("@core legacy releases remain valid while newly assembled runtimes require Arc", () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-verify-legacy-"));
    try {
        const root = writeCompleteRelease(prefix, "vera-legacy");
        expect(() => verifyPackedRelease(root, prefix)).not.toThrow();
        expect(() => verifyArcRuntime(root)).toThrow(/missing packages/);
        mkdirSync(join(root, "packages", "unrelated"), { recursive: true });
        expect(() => verifyPackedRelease(root, prefix)).not.toThrow();
        expect(() => verifyArcRuntime(root)).toThrow(/missing packages\/arc/);
        rmSync(join(root, "packages"), { recursive: true });
        writeFileSync(join(root, "packages"), "legacy file");
        expect(() => verifyPackedRelease(root, prefix)).not.toThrow();
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

test("@core installed verification accepts future Arc layouts", () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-verify-future-"));
    try {
        const root = writeCompleteRelease(prefix, "vera-future");
        writeArcRuntime(root);
        for (const path of [
            "packages/arc/src/due.ts",
            "packages/arc/src/operation-names.ts",
            "packages/arc/src/operations.ts",
            "packages/arc/src/value-validation.ts",
        ]) {
            rmSync(join(root, path));
        }
        mkdirSync(join(root, "packages", "other"));
        mkdirSync(join(root, "packages", "arc", "extra"));
        expect(() => verifyPackedRelease(root, prefix)).not.toThrow();
        expect(() => verifyArcRuntime(root)).toThrow("missing packages/arc/src/due.ts");
        for (const path of ARC_RUNTIME_FILES) {
            writeFileSync(join(root, path), "");
        }
        expect(() => verifyArcRuntime(root)).toThrow("unexpected package other");
        rmSync(join(root, "packages", "other"), { recursive: true });
        expect(() => verifyArcRuntime(root)).toThrow("unexpected Arc package entry extra");
        rmSync(join(root, "packages", "arc", "src"), { recursive: true });
        rmSync(join(root, "packages", "arc", "package.json"));
        expect(() => verifyPackedRelease(root, prefix)).not.toThrow();
        expect(() => verifyArcRuntime(root)).toThrow("missing packages/arc/src");
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

test("@core Arc releases require the runtime files and exclude other packages", () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-verify-arc-"));
    try {
        const root = writeCompleteRelease(prefix, "vera-arc");
        writeArcRuntime(root);
        expect(() => verifyPackedRelease(root, prefix)).not.toThrow();
        for (const path of ARC_RUNTIME_FILES) {
            rmSync(join(root, path));
            expect(() => verifyPackedRelease(root, prefix)).not.toThrow();
            expect(() => verifyArcRuntime(root)).toThrow(`missing ${path}`);
            writeFileSync(join(root, path), "");
        }
        mkdirSync(join(root, "packages", "other"));
        expect(() => verifyArcRuntime(root)).toThrow("unexpected package other");
        rmSync(join(root, "packages", "other"), { recursive: true });
        mkdirSync(join(root, "packages", "arc", "test"));
        expect(() => verifyArcRuntime(root)).toThrow("unexpected Arc package entry test");
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

test("@core installed verification rejects Arc files and symlinks", () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-verify-arc-link-"));
    try {
        const root = writeCompleteRelease(prefix, "vera-arc-link");
        const arc = join(root, "packages", "arc");
        mkdirSync(join(root, "packages"));
        writeFileSync(arc, "not a directory");
        expect(() => verifyPackedRelease(root, prefix)).toThrow("packages/arc is not a directory");
        rmSync(arc);
        symlinkSync(join(root, "src"), arc, "dir");
        expect(() => verifyPackedRelease(root, prefix)).toThrow("packages/arc is not a directory");
        rmSync(arc);
        symlinkSync(join(root, "missing"), arc, "dir");
        expect(() => verifyPackedRelease(root, prefix)).toThrow("packages/arc is not a directory");
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

test("@core installed verification keeps Arc inside the release through parent links", () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-verify-arc-parent-"));
    try {
        const root = writeCompleteRelease(prefix, "vera-arc-parent");
        const packages = join(root, "packages");
        const inside = join(root, "package-data");
        mkdirSync(join(inside, "arc"), { recursive: true });
        symlinkSync(inside, packages, "dir");
        expect(() => verifyPackedRelease(root, prefix)).not.toThrow();
        expect(() => verifyArcRuntime(root)).toThrow("packages is not a directory");
        rmSync(packages);
        const outside = join(prefix, "outside");
        mkdirSync(join(outside, "arc"), { recursive: true });
        symlinkSync(outside, packages, "dir");
        expect(() => verifyPackedRelease(root, prefix)).toThrow("packages/arc is outside the release");
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

test("verifyPackedRelease refuses a missing annex asset", () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-verify-annex-"));
    try {
        const root = writeCompleteRelease(prefix, "vera-missing");
        rmSync(join(root, "annex", "main.js"));
        expect(() => verifyPackedRelease(root, prefix)).toThrow(/missing annex\/main.js/);
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

test("verifyPackedRelease refuses an annex digest that does not match", () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-verify-digest-"));
    try {
        const root = writeCompleteRelease(prefix, "vera-digest");
        writeFileSync(join(root, "annex", "main.js"), "changed\n");
        expect(() => verifyPackedRelease(root, prefix)).toThrow(/annex digest/);
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

test("verifyPackedRelease refuses a wrapper that is not executable", () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-verify-exec-"));
    try {
        const root = writeCompleteRelease(prefix, "vera-exec");
        chmodSync(join(root, RELEASE_HOST_NAME), 0o644);
        expect(() => verifyPackedRelease(root, prefix)).toThrow(/host is not executable/);
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

test("verifyPackedRelease refuses a missing session worker entry", () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-verify-session-worker-"));
    try {
        const root = writeCompleteRelease(prefix, "vera-no-session-worker");
        rmSync(join(root, "clients", "host", "session-worker.ts"));
        expect(() => verifyPackedRelease(root, prefix)).toThrow(/missing clients\/host\/session-worker.ts/);
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

test("a bundled release must include its bundled entry points", () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-verify-bundle-"));
    try {
        const root = writeCompleteRelease(prefix, "vera-no-bundle-entry");
        mkdirSync(join(root, "bundle"));
        expect(() => verifyPackedRelease(root, prefix)).toThrow(/missing bundle\/clients\/cli\/main.js/);
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});


test("an executable release must include its executable", () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-verify-binary-"));
    try {
        const root = writeCompleteRelease(prefix, "vera-no-binary");
        writeFileSync(join(root, RELEASE_CLI_NAME), "#!/bin/sh\nexec vera-bin\n", { mode: 0o755 });
        expect(() => verifyPackedRelease(root, prefix)).toThrow(/missing executable vera-bin/);
        writeFileSync(join(root, "vera-bin"), "binary", { mode: 0o755 });
        expect(() => verifyPackedRelease(root, prefix)).not.toThrow();
        writeFileSync(join(root, RELEASE_CLI_NAME), '#!/bin/sh\n"$here/vera-arc"\nexec vera-bin\n', { mode: 0o755 });
        expect(() => verifyPackedRelease(root, prefix)).toThrow(/missing executable vera-arc/);
        writeFileSync(join(root, "vera-arc"), "binary", { mode: 0o755 });
        expect(() => verifyPackedRelease(root, prefix)).not.toThrow();
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});
