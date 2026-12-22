import { afterEach, beforeEach, expect, test } from "bun:test";
import {
    chmodSync,
    existsSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    rmSync,
    statSync,
    unlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { RELEASE_PAGE_SERVER_NAME, releaseManifestPath } from "../../src/release/layout.ts";
import { parseReleaseManifest } from "../../src/release/manifest.ts";
import { ensureTestReleaseStub, type TestReleaseStubOptions } from "../support/release-stub.ts";

let root: string;

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "vera-release-stub-"));
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

function stubOptions(bunPath = "/opt/test/bun"): TestReleaseStubOptions {
    return {
        releaseRoot: join(root, "current"),
        scratchDir: root,
        bunPath,
        sources: {
            cli: join(root, "src", "cli.ts"),
            host: join(root, "src", "host.ts"),
            worker: join(root, "src", "worker.ts"),
            sessionWorker: join(root, "src", "session-worker.ts"),
            pageServer: join(root, "src", "page-server.ts"),
            supervisor: join(root, "src", "supervisor.ts"),
        },
        platform: "darwin",
    };
}

function pageServerWrapper(options: TestReleaseStubOptions): string {
    return join(options.releaseRoot, RELEASE_PAGE_SERVER_NAME);
}

test("writes the manifest and wrappers when none exist", () => {
    const options = stubOptions();

    expect(ensureTestReleaseStub(options)).toBe(true);

    expect(parseReleaseManifest(readFileSync(releaseManifestPath(options.releaseRoot), "utf8")).platform).toBe("darwin");
    expect(readFileSync(pageServerWrapper(options), "utf8")).toContain("/opt/test/bun");
    expect(statSync(pageServerWrapper(options)).mode & 0o111).not.toBe(0);
});

function modifiedTimes(releaseRoot: string): Record<string, number> {
    const times: Record<string, number> = {};
    for (const name of readdirSync(releaseRoot)) times[name] = statSync(join(releaseRoot, name)).mtimeMs;
    return times;
}

test("a current stub is left untouched and no scratch folder stays behind", () => {
    const options = stubOptions();
    ensureTestReleaseStub(options);
    const before = modifiedTimes(options.releaseRoot);

    expect(ensureTestReleaseStub(options)).toBe(false);

    expect(modifiedTimes(options.releaseRoot)).toEqual(before);
    expect(readdirSync(root).sort()).toEqual(["current"]);
});

test("a wrapper that lost its executable bit is replaced", () => {
    const options = stubOptions();
    ensureTestReleaseStub(options);
    chmodSync(pageServerWrapper(options), 0o644);

    expect(ensureTestReleaseStub(options)).toBe(true);

    expect(statSync(pageServerWrapper(options)).mode & 0o777).toBe(0o755);
});

test("a deleted wrapper is written again", () => {
    const options = stubOptions();
    ensureTestReleaseStub(options);
    unlinkSync(pageServerWrapper(options));

    expect(ensureTestReleaseStub(options)).toBe(true);

    expect(existsSync(pageServerWrapper(options))).toBe(true);
});

test("a wrapper that differs from what the code writes is replaced", () => {
    const options = stubOptions();
    ensureTestReleaseStub(options);
    writeFileSync(pageServerWrapper(options), "#!/bin/sh\nexit 1\n");

    expect(ensureTestReleaseStub(options)).toBe(true);

    expect(readFileSync(pageServerWrapper(options), "utf8")).toContain("/opt/test/bun");
});

test("a new Bun path rewrites the wrappers", () => {
    ensureTestReleaseStub(stubOptions("/opt/old/bun"));
    const options = stubOptions("/opt/new/bun");

    expect(ensureTestReleaseStub(options)).toBe(true);

    const wrapper = readFileSync(pageServerWrapper(options), "utf8");
    expect(wrapper).toContain("/opt/new/bun");
    expect(wrapper).not.toContain("/opt/old/bun");
});

test("a corrupt manifest is replaced", () => {
    const options = stubOptions();
    ensureTestReleaseStub(options);
    writeFileSync(releaseManifestPath(options.releaseRoot), "{");

    expect(ensureTestReleaseStub(options)).toBe(true);

    expect(parseReleaseManifest(readFileSync(releaseManifestPath(options.releaseRoot), "utf8")).build_id).toBe("vera-test");
});
