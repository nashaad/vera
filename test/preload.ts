import "./pin-home.ts";

import { afterAll } from "bun:test";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { VERA_HOME_ENV, veraHomeDirectory } from "../src/profile-paths.ts";
import { packedReleaseRoot } from "../src/release/layout.ts";
import { releaseSourceEntries } from "../src/release/wrappers.ts";
import { TEST_TEMP_BASE, TEST_TEMP_ROOT, TEST_USER_HOME, TEST_VERA_HOME } from "./pin-home.ts";
import { ensureTestReleaseStub } from "./support/release-stub.ts";
import { sweepStaleTestRoots } from "./support/temp-root.ts";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));

if (process.env[VERA_HOME_ENV] !== TEST_VERA_HOME) {
    throw new Error("tests need VERA_HOME pinned to their temporary home");
}

const home = veraHomeDirectory();
mkdirSync(home, { recursive: true });

// Bun runs no `process.on("exit")` handlers at the end of a test run, but a
// preload `afterAll` does fire, once per process.
sweepStaleTestRoots(TEST_TEMP_BASE);
afterAll(() => {
    TEST_TEMP_ROOT.remove();
});

if (process.env.HOME !== TEST_USER_HOME) {
    throw new Error(
        `tests need HOME at ${TEST_USER_HOME}, got ${process.env.HOME ?? ""}`,
    );
}
if (!packedReleaseRoot().includes(".vera-test-user")) {
    throw new Error(
        `tests would write a release stamp at ${packedReleaseRoot()}`,
    );
}

mkdirSync(TEST_USER_HOME, { recursive: true, mode: 0o700 });

ensureTestReleaseStub({
    releaseRoot: packedReleaseRoot(),
    scratchDir: TEST_USER_HOME,
    bunPath: process.execPath,
    sources: releaseSourceEntries(REPO_ROOT),
});
